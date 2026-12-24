export type RefEntry = { name: string; oid: string };
export type TreeNode = { id: string; name: string; path: string; kind: 'folder' | 'ref'; children: TreeNode[] };
export type TreeRow = { node: TreeNode; depth: number; parent: string | null; expanded: boolean };

export function buildRefTree(refs: RefEntry[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const indexes = new WeakMap<TreeNode[], Map<string, TreeNode>>();
  for (const ref of refs) {
    const parts = ref.name.split('/');
    let siblings = roots;
    let path = '';
    parts.forEach((name, partIndex) => {
      path = path ? `${path}/${name}` : name;
      const kind = partIndex === parts.length - 1 ? 'ref' : 'folder';
      let index = indexes.get(siblings);
      if (!index) {
        index = new Map();
        indexes.set(siblings, index);
      }
      let node = index.get(`${kind}:${path}`);
      if (!node) {
        node = { id: `${kind}:${path}`, name, path, kind, children: [] };
        siblings.push(node);
        index.set(node.id, node);
      }
      siblings = node.children;
    });
  }
  function sort(nodes: TreeNode[]) {
    nodes.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || a.name.localeCompare(b.name));
    for (const node of nodes) sort(node.children);
  }
  sort(roots);
  return roots;
}

export function currentAncestors(currentBranch: string | null): Set<string> {
  const parts = currentBranch?.split('/') ?? [];
  return new Set(parts.slice(0, -1).map((_, index) => `folder:${parts.slice(0, index + 1).join('/')}`));
}

export function visibleTree(nodes: TreeNode[], expanded: ReadonlySet<string>, query = ''): TreeRow[] {
  const needle = query.toLocaleLowerCase();
  const matches = (node: TreeNode): boolean => node.kind === 'ref'
    ? node.path.toLocaleLowerCase().includes(needle) : node.children.some(matches);
  const rows: TreeRow[] = [];
  function visit(siblings: TreeNode[], depth: number, parent: string | null) {
    for (const node of siblings) {
      if (needle && !matches(node)) continue;
      const isExpanded = node.kind === 'folder' && (Boolean(needle) || expanded.has(node.id));
      rows.push({ node, depth, parent, expanded: isExpanded });
      if (isExpanded) visit(node.children, depth + 1, node.id);
    }
  }
  visit(nodes, 0, null);
  return rows;
}
