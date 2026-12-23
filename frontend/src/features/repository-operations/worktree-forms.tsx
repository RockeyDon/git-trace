import { useState } from 'react';
import { operationDefaults } from './defaults';
import { CheckField, Fields, Note, TextField, type FormProps } from './form-controls';

export function CreateStashForm({ context, busy, submit }: FormProps) {
  const [message, setMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState<boolean>(operationDefaults.includeUntracked);
  return <Fields busy={busy} blocked={!context.head} confirm="创建贮藏"
    onSubmit={() => submit({ message: message.trim() || undefined, includeUntracked })}>
    <TextField label="说明（可选）" value={message} onChange={setMessage} />
    <CheckField label="包含未跟踪文件" value={includeUntracked} onChange={setIncludeUntracked} />
    <Note>只贮藏未暂存组的改动，保留当前暂存区。</Note>
  </Fields>;
}

export function ApplyStashForm({ target, busy, submit }: FormProps) {
  const [dropAfter, setDropAfter] = useState<boolean>(operationDefaults.dropAfter);
  const [reinstateIndex, setReinstateIndex] = useState<boolean>(operationDefaults.reinstateIndex);
  return <Fields busy={busy} blocked={!target?.oid} confirm="应用贮藏" onSubmit={() => submit({ dropAfter, reinstateIndex })}>
    <CheckField label="应用成功后删除该贮藏" value={dropAfter} onChange={setDropAfter} />
    <CheckField label="同时恢复原暂存状态" value={reinstateIndex} onChange={setReinstateIndex} />
    <Note>若应用发生冲突，贮藏条目会保留。</Note>
  </Fields>;
}

export function DeleteStashForm({ target, busy, submit }: FormProps) {
  return <Fields busy={busy} blocked={!target?.oid} danger confirm="确认删除贮藏" onSubmit={() => submit()}>
    <Note danger>将删除这条贮藏，不会将其改动应用到工作区。</Note>
  </Fields>;
}

export function DiscardForm({ target, busy, submit }: FormProps) {
  const staged = target?.group === 'staged';
  const available = Boolean(target?.snapshotId && target.entryId && (staged || target.group === 'unstaged'));
  return <Fields busy={busy} blocked={!available} danger confirm="确认丢弃" onSubmit={() => submit()}>
    <TextField label="改动分组" value={staged ? '已暂存' : '未暂存'} readOnly />
    <Note danger>{staged ? '丢弃此文件已暂存的改动，保留未暂存组。' : '丢弃此文件未暂存的改动，保留暂存区；未跟踪文件可能被移除。'} 此操作无法撤销。</Note>
  </Fields>;
}

export function RecoveryForm({ context, busy, submit, abort }: FormProps & { abort: boolean }) {
  return <Fields busy={busy} blocked={!context.state || (!abort && context.conflicts)} danger={abort} confirm={abort ? '确认中止' : '继续操作'}
    onSubmit={() => submit()}>
    <Note danger={abort}>{abort ? '尝试恢复到操作开始前的状态。过程中解决冲突的改动可能丢失。'
      : context.conflicts ? '请先解决冲突，并暂存解决后的文件。' : '使用当前已暂存的解决结果继续操作。'}</Note>
  </Fields>;
}
