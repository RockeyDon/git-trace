import { useEffect, useState } from 'react';
import { createHistoryApi } from '../history/api';
import { useProjectScope } from '../../shared/project-scope';
import { headLabel, operationDefaults } from './defaults';
import { Fields, Note, SelectField, TextField, type FormProps } from './form-controls';
import type { OperationRequest } from './types';

export function MergeForm({ context, target, busy, submit }: FormProps) {
  const [strategy, setStrategy] = useState('normal');
  return <Fields busy={busy} blocked={!target || !context.currentBranch || target.name === context.currentBranch} confirm="合并"
    onSubmit={() => submit({ strategy })}>
    <TextField label="合并到" value={headLabel(context)} readOnly />
    <SelectField label="合并方式" value={strategy} onChange={setStrategy}
      choices={[{value: 'normal', label: '常规合并（允许快进）'}, {value: 'no-ff', label: '始终创建合并提交（no-ff）'}]} />
    <Note>合并前请确保暂存区和工作区均无未提交改动。</Note>
  </Fields>;
}

export function RebaseForm({ context, target, busy, submit }: FormProps) {
  return <Fields busy={busy} blocked={!target || !context.currentBranch || target.name === context.currentBranch} confirm="开始变基" onSubmit={() => submit()}>
    <TextField label="要变基的当前分支" value={headLabel(context)} readOnly />
    <Note>把当前分支的提交重新应用到目标之上，会改写这些提交的 ID。请先确保暂存区和工作区均无未提交改动。</Note>
  </Fields>;
}

export function RevertForm({ context, target, busy, submit }: FormProps) {
  const scope = useProjectScope();
  const [historyApi] = useState(() => createHistoryApi(scope?.runtimeId));
  const [loaded, setLoaded] = useState<{ parents?: readonly string[]; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const [mainline, setMainline] = useState('');
  const suppliedParents = target?.parents;
  const commit = target?.oid ?? target?.name;
  const parents = suppliedParents ?? loaded.parents;
  useEffect(() => {
    if (suppliedParents || !commit) return;
    let active = true;
    void historyApi.loadCommit(commit).then(detail => { if (active) setLoaded({parents: detail.parents}); },
      error => { if (active) setLoaded({error: String(error)}); });
    return () => { active = false; };
  }, [commit, suppliedParents, attempt]);
  const merge = Boolean(parents && parents.length > 1);
  const retry = () => { setLoaded({}); setAttempt(value => value + 1); };
  return <Fields busy={busy} blocked={!target || !context.currentBranch || !parents || (merge && !mainline)} confirm="还原提交"
    onSubmit={() => submit({ mainline: merge ? Number(mainline) : undefined })}>
    <TextField label="目标分支" value={headLabel(context)} readOnly />
    {!parents && !loaded.error && <Note>正在读取提交的父节点…</Note>}
    {loaded.error && <><Note danger>{loaded.error}</Note><button className="operation-button" type="button" onClick={retry}>重试读取</button></>}
    {merge && <SelectField label="主线父节点" value={mainline} onChange={setMainline}
      choices={parents!.map((oid, index) => ({value: `${index + 1}`, label: `父节点 ${index + 1} · ${oid.slice(0, 12)}`}))} />}
    <Note>在当前分支创建新提交以抵消目标提交的改动，不删除历史。</Note>
  </Fields>;
}

const resetModes = [{value: 'soft', label: 'Soft · 保留暂存区和工作区'}, {value: 'mixed', label: 'Mixed · 重置暂存区（默认）'},
  {value: 'hard', label: 'Hard · 重置暂存区和工作区'}] as const;
type ResetMode = NonNullable<OperationRequest['resetMode']>;
const effects: Record<ResetMode, string> = {
  soft: '移动当前分支，保留暂存区内容和工作区文件。',
  mixed: '移动当前分支，将暂存区重置到目标提交，但保留工作区文件。',
  hard: '移动当前分支，覆盖暂存区与工作区。未提交改动会丢失，阻挡目标文件的未跟踪或已忽略文件也可能被删除。',
};

export function ResetForm({ context, target, busy, submit }: FormProps) {
  const [resetMode, setMode] = useState<ResetMode>(operationDefaults.resetMode);
  const [confirmedToken, setConfirmedToken] = useState<string | null>(null);
  const confirmed = confirmedToken === context.token;
  return <Fields busy={busy} blocked={!target || !context.currentBranch || (resetMode === 'hard' && !confirmed)} danger confirm="确认重置"
    onSubmit={() => submit({ resetMode })}>
    <TextField label="要重置的当前分支" value={headLabel(context)} readOnly />
    <SelectField label="重置方式" value={resetMode} choices={resetModes} onChange={value => { setMode(value as ResetMode); setConfirmedToken(null); }} />
    <Note danger={resetMode === 'hard'}>{effects[resetMode]}</Note>
    {resetMode === 'hard' && <label className="operation-check"><input type="checkbox" checked={confirmed}
      onChange={event => setConfirmedToken(event.currentTarget.checked ? context.token : null)} />我确认覆盖未提交改动</label>}
  </Fields>;
}
