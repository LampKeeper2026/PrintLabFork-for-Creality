export function manualsUrl({ project, group, category, ext, item } = {}) {
  const sp = new URLSearchParams();
  if (project) sp.set('project', project);
  else if (group) sp.set('group', group);
  if (category && category !== 'all') sp.set('category', category);
  if (ext && ext !== 'all') sp.set('ext', ext);
  if (item) sp.set('item', item);
  const qs = sp.toString();
  return '#/manuals' + (qs ? '?' + qs : '');
}

export function parseStandaloneManualsRoute() {
  const hashRaw = location.hash.startsWith('#/') ? location.hash.slice(2) : '';
  const [hashPath, hashQuery] = hashRaw.split('?');
  const hashBase = (hashPath || '').split('/')[0];
  const hashParams = new URLSearchParams(hashQuery || '');
  const searchParams = new URLSearchParams(location.search || '');
  const isManuals =
    hashBase === 'manuals' ||
    hashParams.get('view') === 'manuals' ||
    searchParams.get('view') === 'manuals';
  if (!isManuals) return null;
  const project = hashParams.get('project') || searchParams.get('project') || null;
  const rawGroup = hashParams.get('group') || searchParams.get('group') || null;
  const validProject = project && /^P[0-9]{3,}$/i.test(project) ? project.toUpperCase() : null;
  const validGroup = !validProject && rawGroup && /^[a-z0-9][a-z0-9_-]*$/i.test(rawGroup) ? rawGroup : null;
  const hasScope = Boolean(validProject || validGroup);
  const category = hashParams.get('category') || searchParams.get('category') || (hasScope ? 'related' : 'all');
  const ext = hashParams.get('ext') || searchParams.get('ext') || 'all';
  const item = hashParams.get('item') || searchParams.get('item') || null;
  return {
    project: validProject,
    group: validGroup,
    category,
    ext,
    item,
  };
}
