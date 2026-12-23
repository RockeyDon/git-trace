import { useState } from 'react';
import { checkoutDefaults, headLabel, networkDefaults, shortRef, splitRemote } from './defaults';
import { CheckField, Fields, Note, SelectField, TextField, type FormProps } from './form-controls';

const checkoutExisting = { value: 'existing', label: '检出现有本地分支' };
const checkoutNew = { value: 'new', label: '创建并检出新分支' };
const checkoutDetach = { value: 'detach', label: '检出到分离 HEAD' };

export function CheckoutForm({ context, target, busy, submit }: FormProps) {
  const defaults = checkoutDefaults(context, target);
  const [strategy, setStrategy] = useState(defaults.strategy);
  const [branch, setBranch] = useState(defaults.branch);
  const [newBranch, setNewBranch] = useState(defaults.newBranch);
  const [track, setTrack] = useState(defaults.setUpstream);
  const local = context.branches.filter(item => item.name.startsWith('refs/heads/'));
  const choices = !target || target.kind === 'localBranch' || target.kind === 'remoteBranch' ? [checkoutExisting, checkoutNew, checkoutDetach] : [checkoutNew, checkoutDetach];
  const existing = local.find(item => item.name === branch);
  const duplicate = local.some(item => shortRef(item.name) === newBranch.trim());
  const blocked = strategy === 'existing' ? !existing || Boolean(existing.worktree && existing.name !== context.currentBranch)
    : strategy === 'new' ? (!target && !context.head) || !newBranch.trim() || duplicate : !target && !context.head;
  return <Fields busy={busy} blocked={blocked} confirm="检出" onSubmit={() => submit({ strategy,
    branch: strategy === 'existing' ? branch : undefined, newBranch: strategy === 'new' ? newBranch.trim() : undefined,
    setUpstream: strategy === 'new' && target?.kind === 'remoteBranch' && track })}>
    <SelectField label="方式" choices={choices} value={strategy} onChange={setStrategy} />
    {strategy === 'existing' && (target?.kind === 'localBranch' ? <TextField label="本地分支" value={shortRef(branch)} readOnly />
      : <SelectField label="本地分支" value={branch} onChange={setBranch} choices={local.map(item => ({value: item.name, label: shortRef(item.name)}))} />)}
    {strategy === 'existing' && existing?.worktree && existing.name !== context.currentBranch && <Note>此分支已被其他工作树检出：{existing.worktree}</Note>}
    {strategy === 'new' && <TextField label="新分支名称" value={newBranch} onChange={setNewBranch} required />}
    {strategy === 'new' && duplicate && <Note>已有同名本地分支，请改用其他名称。</Note>}
    {strategy === 'new' && target?.kind === 'remoteBranch' && <CheckField label="跟踪此远程分支" value={track} onChange={setTrack} />}
    {strategy === 'detach' && <Note>HEAD 将指向提交，而不是分支。本次检出后产生的提交不会自动归入任何分支。</Note>}
  </Fields>;
}

export function TrackForm({ context, target, busy, submit }: FormProps) {
  const defaults = networkDefaults(context, target);
  const [remote, setRemote] = useState(defaults.remote);
  const [branch, setBranch] = useState(defaults.remoteBranch);
  const [unset, setUnset] = useState(false);
  const available = context.branches.filter(item => splitRemote(item.name.startsWith('refs/remotes/') ? item.name : '', context)?.remote === remote)
    .map(item => ({ value: splitRemote(item.name, context)!.branch, label: shortRef(item.name) }));
  const chooseRemote = (value: string) => {
    setRemote(value);
    const first = context.branches.map(item => item.name.startsWith('refs/remotes/') ? splitRemote(item.name, context) : null).find(item => item?.remote === value);
    setBranch(first?.branch ?? '');
  };
  return <Fields busy={busy} blocked={!defaults.branch || (!unset && (!remote || !available.some(item => item.value === branch))) || (unset && !defaults.hasUpstream)}
    confirm={unset ? '解除跟踪' : '设置上游'} onSubmit={() => submit({ branch: defaults.branch, strategy: unset ? 'unset' : 'set',
      remote: unset ? undefined : remote, remoteBranch: unset ? undefined : branch })}>
    <TextField label="本地分支" value={shortRef(defaults.branch)} readOnly />
    {defaults.hasUpstream && <CheckField label="解除现有上游跟踪" value={unset} onChange={setUnset} />}
    {!unset && <><SelectField label="远程" choices={context.remotes.map(item => ({value: item.name, label: item.name}))} value={remote} onChange={chooseRemote} />
      <SelectField label="上游分支" choices={available} value={branch} onChange={setBranch} />
      {!available.length && <Note>此远程没有已知的跟踪分支。可先获取远程引用。</Note>}</>}
  </Fields>;
}

export function RenameForm({ target, context, busy, submit }: FormProps) {
  const old = target?.name ?? context.currentBranch ?? '';
  const [name, setName] = useState(shortRef(old));
  return <Fields busy={busy} blocked={!old || !name.trim() || shortRef(old) === name.trim() || context.branches.some(item => item.name === `refs/heads/${name.trim()}`)}
    confirm="重命名" onSubmit={() => submit({ branch: old, newBranch: name.trim() })}>
    <TextField label="原名称" value={shortRef(old)} readOnly />
    <TextField label="新名称" value={name} onChange={setName} required />
  </Fields>;
}

export function DeleteRefForm({ context, kind, target, busy, submit }: FormProps & { kind: 'deleteBranch' | 'deleteRemoteBranch' | 'deleteTag' }) {
  const [force, setForce] = useState(false);
  const local = kind === 'deleteBranch';
  const remote = kind === 'deleteRemoteBranch';
  const ref = context.branches.find(item => item.name === target?.name);
  const location = remote ? splitRemote(target?.name, context) : null;
  return <Fields busy={busy} blocked={!target || (local && (target.name === context.currentBranch || Boolean(ref?.worktree))) || (remote && !location)}
    danger confirm="确认删除" onSubmit={() => submit({ force: local && force, remote: location?.remote, remoteBranch: location?.branch })}>
    <Note danger>{remote ? '此操作会删除远程仓库上的分支，影响其他协作者。' : local ? '此操作会删除本地分支引用；不会删除对应的远程分支。' : '此操作会删除本地标签；不会删除远程标签。'}</Note>
    {local && target?.name === context.currentBranch && <Note>不能删除当前分支（{headLabel(context)}）。</Note>}
    {local && ref?.worktree && target?.name !== context.currentBranch && <Note>此分支正被工作树使用：{ref.worktree}</Note>}
    {local && <CheckField label="强制删除（即使分支尚未合并）" value={force} onChange={setForce} />}
  </Fields>;
}

export function TagForm({ target, context, busy, submit }: FormProps) {
  const [name, setName] = useState('');
  const [annotated, setAnnotated] = useState(false);
  const [message, setMessage] = useState('');
  return <Fields busy={busy} blocked={(!target && !context.head) || !name.trim() || (annotated && !message.trim())} confirm="创建标签"
    onSubmit={() => submit({ branch: name.trim(), annotated, message: annotated ? message.trim() : undefined })}>
    <TextField label="标签名称" value={name} onChange={setName} required />
    <SelectField label="标签类型" value={annotated ? 'annotated' : 'lightweight'} onChange={value => setAnnotated(value === 'annotated')}
      choices={[{ value: 'lightweight', label: '轻量标签' }, { value: 'annotated', label: '附注标签' }]} />
    {annotated && <TextField label="标签说明" value={message} onChange={setMessage} multiline required />}
  </Fields>;
}
