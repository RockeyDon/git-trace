export type Shell = { id: string; name: string; path: string };
export type ShellList = { defaultId: string; shells: Shell[] };
export type TerminalSize = { cols: number; rows: number };
export type TerminalEvent =
  | { type: 'output'; sessionId: string; data: number[]; sequence: number }
  | { type: 'exit'; sessionId: string; code: number | null }
  | { type: 'error'; sessionId: string; message: string };

type Transport = {
  open(shellId: string, size: TerminalSize, onEvent: (event: TerminalEvent) => void): Promise<{ sessionId: string }>;
  close(sessionId: string): Promise<void>;
  resize(sessionId: string, size: TerminalSize): Promise<void>;
  write(sessionId: string, data: string): Promise<void>;
  acknowledge(sessionId: string, sequence: number): Promise<void>;
};

export type TerminalState = { kind: 'idle' | 'starting' | 'running' }
  | { kind: 'exited'; code: number | null }
  | { kind: 'error'; message: string };

type Session = {
  generation: number;
  id?: string;
  eventId?: string;
  phase: 'open' | 'exited' | 'failed';
  output: Extract<TerminalEvent, { type: 'output' }>[];
  outputBusy: boolean;
  input: string;
  inputBusy: boolean;
  size: TerminalSize;
  resizeBusy: boolean;
};

const writeSize = 16 * 1024;
const maxQueuedInput = 1024 * 1024;

export function errorMessage(error: unknown): string {
  return (typeof error === 'string' ? error.trim() : error instanceof Error ? error.message : '') || '操作失败';
}

export function createTerminalSession(transport: Transport, display: {
  write(data: Uint8Array): Promise<void>;
  reset(): void;
  onState(state: TerminalState): void;
  onInputFull(): void;
}, initialSize: TerminalSize) {
  let size = initialSize;
  let generation = 0;
  let disposed = false;
  let pending: { shellId: string | null; generation: number } | undefined;
  let transitioning = false;
  let active: Session | undefined;
  let painting = Promise.resolve();

  const isCurrent = (session: Session) => !disposed && session === active && session.generation === generation;
  const canPaint = (session: Session) => isCurrent(session) && session.phase !== 'failed';
  const canSend = (session: Session): session is Session & { id: string } => isCurrent(session) && session.phase === 'open' && session.id !== undefined;

  function fail(session: Session, message: string) {
    if (!canPaint(session)) return;
    session.phase = 'failed';
    session.input = '';
    session.output.length = 0;
    // Closing releases the PTY even when the backend is waiting for an ACK that will never arrive.
    pending = { shellId: null, generation };
    display.onState({ kind: 'error', message });
    void reconcile();
  }

  async function drainOutput(session: Session) {
    if (session.outputBusy) return;
    session.outputBusy = true;
    try {
      // The PTY caps unacknowledged output. Only hand xterm another chunk after it has parsed the previous one.
      while (canPaint(session) && session.output.length) {
        const event = session.output.shift()!;
        painting = display.write(Uint8Array.from(event.data));
        await painting;
        if (canPaint(session)) await transport.acknowledge(event.sessionId, event.sequence);
      }
    } catch (error) {
      fail(session, errorMessage(error));
    } finally {
      session.outputBusy = false;
    }
  }

  function receive(session: Session, event: TerminalEvent) {
    if (!canPaint(session) || (session.id ?? session.eventId ?? event.sessionId) !== event.sessionId) return;
    session.eventId ??= event.sessionId;
    if (event.type === 'output') {
      session.output.push(event);
      void drainOutput(session);
    } else if (event.type === 'exit') {
      if (session.phase !== 'open') return;
      session.phase = 'exited';
      session.input = '';
      display.onState({ kind: 'exited', code: event.code });
      pending = { shellId: null, generation };
      void reconcile();
    } else {
      fail(session, event.message);
    }
  }

  async function drainInput(session: Session) {
    if (session.inputBusy) return;
    session.inputBusy = true;
    try {
      while (canSend(session) && session.input.length) {
        let end = Math.min(session.input.length, writeSize);
        const last = session.input.charCodeAt(end - 1);
        if (end < session.input.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
        const chunk = session.input.slice(0, end);
        session.input = session.input.slice(end);
        await transport.write(session.id, chunk);
      }
    } catch (error) {
      if (session.phase === 'open') fail(session, errorMessage(error));
    } finally {
      session.inputBusy = false;
    }
  }

  async function syncSize(session: Session) {
    if (session.resizeBusy) return;
    session.resizeBusy = true;
    try {
      while (canSend(session) && (session.size.cols !== size.cols || session.size.rows !== size.rows)) {
        const next = size;
        await transport.resize(session.id, next);
        session.size = next;
      }
    } catch (error) {
      if (session.phase === 'open') fail(session, errorMessage(error));
    } finally {
      session.resizeBusy = false;
    }
  }

  async function reconcile() {
    if (transitioning) return;
    transitioning = true;
    while (pending) {
      const target = pending;
      pending = undefined;
      try {
        // Even if open resolves after a switch/disposal, keep ownership of its ID until it has been closed.
        const ownedId = active?.id ?? active?.eventId;
        if (ownedId !== undefined) await transport.close(ownedId);
        active = undefined;
        if (disposed || target.generation !== generation || target.shellId === null) continue;
        // A callback from the previous parser must finish before the screen is reset for a different session.
        await painting.catch(() => undefined);
        if (disposed || target.generation !== generation) continue;
        display.reset();
        const session: Session = {
          generation: target.generation, phase: 'open', output: [], outputBusy: false, input: '', inputBusy: false, size, resizeBusy: false,
        };
        active = session;
        const started = await transport.open(target.shellId, session.size, event => receive(session, event));
        session.id = started.sessionId;
        if (!canSend(session)) continue;
        display.onState({ kind: 'running' });
        void drainInput(session);
        void syncSize(session);
      } catch (error) {
        if (target.shellId !== null && !disposed && target.generation === generation) {
          if (active?.generation === generation) fail(active, errorMessage(error));
          else display.onState({ kind: 'error', message: errorMessage(error) });
        }
      }
    }
    transitioning = false;
  }

  function invalidate() {
    generation += 1;
    if (active) {
      active.output.length = 0;
      active.input = '';
    }
  }

  return {
    start(shellId: string) {
      if (disposed) return;
      invalidate();
      pending = { shellId, generation };
      display.onState({ kind: 'starting' });
      void reconcile();
    },
    resize(next: TerminalSize) {
      size = next;
      if (active) void syncSize(active);
    },
    input(data: string) {
      if (!active || !isCurrent(active) || active.phase !== 'open') return;
      if (active.input.length + data.length > maxQueuedInput) {
        display.onInputFull();
        return;
      }
      active.input += data;
      if (canSend(active)) void drainInput(active);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      invalidate();
      pending = { shellId: null, generation };
      void reconcile();
    },
  };
}
