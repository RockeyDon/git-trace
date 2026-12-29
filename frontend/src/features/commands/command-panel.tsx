import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Icon } from '../../shared/icons';
import { PanelHeader } from '../../shared/panel-header';
import { hasTerminalDrag, readTerminalDrag, quoteTerminalText } from '../../shared/terminal-drag';
import { ShellPicker } from './shell-picker';
import { createTerminalSession, errorMessage, type Shell, type ShellList, type TerminalEvent, type TerminalState } from './terminal-session';
import './command-panel.css';
import { useProjectActive, useProjectScope } from '../../shared/project-scope';
import { useTheme } from '../../theme/runtime';

const ansiColors = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

function terminalTheme(host: HTMLElement): ITheme {
  const styles = getComputedStyle(host);
  const token = (name: string) => styles.getPropertyValue(`--terminal-${name}`).trim();
  const theme: ITheme = { background: token('bg'), foreground: token('fg'), cursor: token('cursor'), selectionBackground: token('selection') };
  for (const color of ansiColors) {
    theme[color] = token(`ansi-${color}`);
    const bright = `bright${color[0].toUpperCase()}${color.slice(1)}` as `bright${Capitalize<typeof color>}`;
    theme[bright] = token(`ansi-bright-${color}`);
  }
  return theme;
}

function createRuntime(runtimeId: string | undefined, host: HTMLDivElement, onState: (state: TerminalState) => void, onInputFull: () => void) {
  const styles = getComputedStyle(host);
  const terminal = new Terminal({
    fontFamily: styles.getPropertyValue('--font-mono').trim(), fontSize: Number.parseFloat(styles.fontSize),
    theme: terminalTheme(host), cursorBlink: true, scrollback: 5000, screenReaderMode: true,
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(host);

  let finishWrite: (() => void) | undefined;
  const session = createTerminalSession({
    open: (shellId, { cols, rows }, onEvent) => invoke('open_terminal', { runtimeId, shellId, cols, rows, onEvent: new Channel<TerminalEvent>(onEvent) }),
    close: sessionId => invoke('close_terminal', { runtimeId, sessionId }),
    resize: (sessionId, { cols, rows }) => invoke('resize_terminal', { runtimeId, sessionId, cols, rows }),
    write: (sessionId, data) => invoke('write_terminal', { runtimeId, sessionId, data }),
    acknowledge: (sessionId, sequence) => invoke('acknowledge_terminal', { runtimeId, sessionId, sequence }),
  }, {
    write: data => new Promise(resolve => {
      const finish = () => { finishWrite = undefined; resolve(); };
      finishWrite = finish;
      terminal.write(data, finish);
    }),
    reset: () => terminal.reset(),
    onState,
    onInputFull,
  }, { cols: terminal.cols, rows: terminal.rows });

  terminal.onData(data => session.input(data));
  terminal.onResize(size => session.resize(size));
  terminal.attachCustomKeyEventHandler(event => {
    if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'c') return true;
    // Let xterm's native copy event copy the selection. Without one, behave like Ctrl+C.
    if (event.type === 'keydown' && !terminal.hasSelection()) {
      event.preventDefault();
      session.input('\x03');
    }
    return false;
  });

  return {
    session,
    terminal,
    attemptedScan: false,
    scanning: false,
    deferredShell: undefined as string | undefined,
    fit() { if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit(); },
    dispose() {
      session.dispose();
      finishWrite?.();
      terminal.dispose();
    },
  };
}

export function CommandPanel({ open }: { open: boolean }) {
  const active = useProjectActive();
  const project = useProjectScope();
  const { resolved } = useTheme();
  const headingId = useId();
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<ReturnType<typeof createRuntime>>(null);
  const selection = useRef<Shell | undefined>(undefined);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [selected, setSelected] = useState<Shell>();
  const [shells, setShells] = useState<Shell[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string>();
  const [state, setState] = useState<TerminalState>({ kind: 'idle' });
  const [inputFull, setInputFull] = useState(false);

  const scan = useCallback(async () => {
    const current = runtime.current;
    if (!current || current.scanning) return;
    current.attemptedScan = true;
    current.scanning = true;
    setScanning(true);
    setScanError(undefined);
    try {
      const catalog = await invoke<ShellList>('list_shells', { runtimeId: project?.runtimeId });
      if (runtime.current !== current) return;
      const initial = catalog.shells.find(shell => shell.id === catalog.defaultId);
      if (!initial) throw new Error('扫描结果缺少默认 Shell');
      setShells(catalog.shells);
      if (!selection.current) {
        selection.current = initial;
        setSelected(initial);
        if (activeRef.current) current.session.start(initial.id);
        else current.deferredShell = initial.id;
      } else {
        const updated = catalog.shells.find(shell => shell.id === selection.current?.id);
        if (updated) {
          selection.current = updated;
          setSelected(updated);
        }
      }
    } catch (error) {
      if (runtime.current === current) setScanError(errorMessage(error));
    } finally {
      current.scanning = false;
      if (runtime.current === current) setScanning(false);
    }
  }, [project?.runtimeId]);

  useLayoutEffect(() => () => {
    runtime.current?.dispose();
    runtime.current = null;
    selection.current = undefined;
  }, []);

  useLayoutEffect(() => {
    if (runtime.current && host.current) runtime.current.terminal.options.theme = terminalTheme(host.current);
  }, [resolved, open]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!active || !open || !element) return;
    const current = runtime.current ??= createRuntime(project?.runtimeId, element, setState, () => setInputFull(true));
    current.fit();
    current.terminal.focus();
    if (!current.attemptedScan) void scan();
    else if (current.deferredShell) {
      current.session.start(current.deferredShell);
      current.deferredShell = undefined;
    }
    const observer = new ResizeObserver(current.fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, open, scan, project?.runtimeId]);

  const start = (shell: Shell) => {
    const current = runtime.current;
    if (!current) return;
    selection.current = shell;
    setSelected(shell);
    setInputFull(false);
    if (active) current.terminal.focus();
    current.session.start(shell.id);
  };

  const error = state.kind === 'error' ? state.message : !selected ? scanError : undefined;
  const working = state.kind === 'starting' ? '正在启动终端…' : !selected && scanning ? '正在扫描 Shell…' : undefined;
  const exit = state.kind === 'exited' ? (state.code === null ? '终端已退出' : `终端已退出（退出码 ${state.code}）`) : undefined;
  const warning = inputFull && state.kind === 'running' ? '输入未发送：内容太长，请分段粘贴。' : undefined;
  const notice = error ?? exit ?? working ?? warning;

  return <section className="command-panel" aria-labelledby={headingId}>
    <PanelHeader id={headingId} label="命令" icon="terminal" primary>
      <ShellPicker visible={open && active} selected={selected} scanning={scanning} shells={shells} error={scanError} onScan={scan} onSelect={start} />
    </PanelHeader>
    <div className="command-terminal" onDragOverCapture={event => {
      if (!active || !open || !hasTerminalDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
    }} onDropCapture={event => {
      if (!active || !open || !hasTerminalDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const text = readTerminalDrag(event.dataTransfer);
      if (text !== null && runtime.current && selection.current && state.kind === 'running') {
        runtime.current.terminal.paste(quoteTerminalText(text, selection.current.name));
        runtime.current.terminal.focus();
      }
    }}>
      <div className="command-terminal-host" ref={host} />
    </div>
    {notice && <div className="command-status" data-error={!!error}>
      <span role={error ? 'alert' : 'status'} title={notice} className="truncate">{notice}</span>
      {selected && (error || exit) && <button type="button" onClick={() => start(selected)}><Icon name="play" />重启终端</button>}
      {!selected && error && <button type="button" onClick={scan}><Icon name="refresh" />重新扫描</button>}
    </div>}
  </section>;
}
