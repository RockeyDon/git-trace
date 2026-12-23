import { useState } from 'react';
import { headLabel, networkDefaults, operationDefaults, shortRef } from './defaults';
import { CheckField, Fields, Note, SelectField, TextField, type FormProps } from './form-controls';

const pullChoices = [{value: 'ff-only', label: '仅快进（默认）'}, {value: 'merge', label: '合并'}, {value: 'rebase', label: '变基'}];

export function PullForm({ context, target, busy, submit }: FormProps) {
  const defaults = networkDefaults(context, target);
  const [remote, setRemote] = useState(defaults.remote);
  const [source, setSource] = useState(defaults.remoteBranch);
  const [strategy, setStrategy] = useState<string>(operationDefaults.pullStrategy);
  const targetRemote = target?.kind === 'remoteBranch';
  const selected = context.branches.find(item => item.name === defaults.branch);
  const switching = Boolean(defaults.branch && defaults.branch !== context.currentBranch);
  const blocked = !defaults.branch || !context.remotes.some(item => item.name === remote) || !source.trim() || (switching && Boolean(selected?.worktree));
  return <Fields busy={busy} blocked={blocked} confirm="拉取"
    onSubmit={() => submit({ branch: defaults.branch, remote, remoteBranch: source.trim(), strategy })}>
    <TextField label="目标本地分支" value={defaults.branch ? shortRef(defaults.branch) : headLabel(context)} readOnly />
    {targetRemote ? <TextField label="来源远程" value={remote} readOnly /> :
      <SelectField label="来源远程" choices={context.remotes.map(item => ({value: item.name, label: item.name}))} value={remote} onChange={setRemote} />}
    <TextField label="来源分支" value={source} readOnly={targetRemote} onChange={setSource} required />
    <SelectField label="整合方式" choices={pullChoices} value={strategy} onChange={setStrategy} />
    {!defaults.branch && <Note>请先检出要拉取到的本地分支。</Note>}
    {switching && <Note>{selected?.worktree ? '此分支已被其他工作树检出。' : '将先检出目标本地分支，再拉取和整合远程改动。'}</Note>}
  </Fields>;
}

export function PushForm({ context, target, busy, submit }: FormProps) {
  const defaults = networkDefaults(context, target);
  const [remote, setRemote] = useState(defaults.remote);
  const [destination, setDestination] = useState(defaults.remoteBranch);
  const [setUpstream, setTrack] = useState(!defaults.hasUpstream);
  const [force, setForce] = useState(false);
  return <Fields busy={busy} blocked={!defaults.branch || !context.remotes.some(item => item.name === remote) || !destination.trim()} danger={force} confirm="推送"
    onSubmit={() => submit({ branch: defaults.branch, remote, remoteBranch: destination.trim(), setUpstream, force })}>
    <TextField label="来源本地分支" value={shortRef(defaults.branch)} readOnly />
    <SelectField label="目标远程" choices={context.remotes.map(item => ({value: item.name, label: item.name}))} value={remote} onChange={setRemote} />
    <TextField label="目标分支" value={destination} onChange={setDestination} required />
    <CheckField label="将目标分支设为上游" value={setUpstream} onChange={setTrack} />
    <CheckField label="使用带租约的强制推送（force-with-lease）" value={force} onChange={setForce} />
    {force && <Note danger>此操作可能重写远程分支的历史；租约仅保护读取服务器状态之后的变化。请确认可以覆盖已有远程提交。</Note>}
  </Fields>;
}

export function FetchForm({ context, busy, submit }: FormProps) {
  return <Fields busy={busy} blocked={context.remotes.length === 0} confirm="获取" onSubmit={() => submit()}>
    <Note>从所有远程获取引用和标签，不合并到当前分支。</Note>
  </Fields>;
}
