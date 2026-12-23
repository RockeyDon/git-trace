import { Channel, invoke } from '@tauri-apps/api/core';
import type { Context, OperationProgress, OperationRequest, OperationResult, RepositoryState } from './types';

export const operationsApi = {
  context: () => invoke<Context>('operation_context'),
  repositoryState: () => invoke<RepositoryState>('repository_state'),
  cancel: (token: string) => invoke<boolean>('cancel_operation', { token }),
  execute: (token: string, request: OperationRequest, progress: (message: string) => void) => {
    const onProgress = new Channel<OperationProgress>();
    onProgress.onmessage = ({message}) => progress(message);
    const target = request.target;
    const wireTarget = target && { kind: target.kind, name: target.name, oid: target.oid, snapshotId: target.snapshotId, entryId: target.entryId, group: target.group };
    return invoke<OperationResult>('execute_operation', { token, request: { ...request, target: wireTarget }, onProgress });
  },
};
