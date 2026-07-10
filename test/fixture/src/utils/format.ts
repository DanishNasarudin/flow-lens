// Junk patterns that must NOT become navigation edges.
export function fmt(title: string, items: string[]) {
  items.push('name');
  const t = title.replace('name', 'value');
  const parts = ['a', 'b'];
  parts.pop();
  history.replace('something');
  return t;
}
