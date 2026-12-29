import { Channel, invoke } from '@tauri-apps/api/core';
import type { Context, OperationProgress, OperationRequest, OperationResult, RepositoryState } from './types';

export const createOperationsApi = (runtimeId?: string) => ({
  context: () => invoke<Context>('operation_context', { runtimeId }),
  repositoryState: () => invoke<RepositoryState>('repository_state', { runtimeId }),
  cancel: (token: string) => invoke<boolean>('cancel_operation', { runtimeId, token }),
  execute: (token: string, request: OperationRequest, progress: (message: string) => void) => {
    const onProgress = new Channel<OperationProgress>();
    onProgress.onmessage = ({message}) => progress(message);
    const target = request.target;
    const wireTarget = target && { kind: target.kind, name: target.name, oid: target.oid, snapshotId: target.snapshotId, entryId: target.entryId, group: target.group };
    return invoke<OperationResult>('execute_operation', { runtimeId, token, request: { ...request, target: wireTarget }, onProgress });
  },
});
