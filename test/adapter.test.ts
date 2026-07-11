/**
 * Adapter regression test. Runs against test/fixture with a stubbed `vscode`
 * module (see vscode-stub.cjs) — no VS Code instance needed.
 */
import { ReactNavigationAdapter } from '../src/adapters/reactNavigation';

(async () => {
  const adapter = new ReactNavigationAdapter();
  const graph = await adapter.scan();
  const rel = (f?: string) => (f ? f.split('/fixture/')[1] : 'no file');
  console.log('NODES:');
  for (const n of [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    console.log(`  ${n.id}${n.pseudo ? ' (pseudo)' : ''} — ${rel(n.file)}`);
  }
  console.log('EDGES:');
  for (const e of graph.edges) {
    console.log(`  ${e.from} -${e.label}${e.synthetic ? '*' : ''}-> ${e.to} @${rel(e.file)}:${e.line}`);
  }

  let fail = 0;
  const expectEdges: [string, string, string, boolean][] = [
    ['Home', 'navigate', 'Payment', false],
    ['Home', 'navigate', 'Setting', false],
    ['Home', 'push', 'Payment', false],       // via import attribution (useCheckout)
    ['Payment', 'replace', 'Profile', false], // ROUTES.PROFILE identifier resolution
    ['Setting', 'navigate', 'Profile', false],// nested navigator target
    ['Setting', 'push', 'Payment', false],    // destructured push with known-screen target
    ['Setting', 'goBack', 'Home', true],      // synthesized back edge
    ['Payment', 'popToTop', 'Home', true],    // synthesized back edge
  ];
  for (const [from, label, to, synthetic] of expectEdges) {
    const hit = graph.edges.find(
      (e) => e.from === from && e.label === label && e.to === to && !!e.synthetic === synthetic
    );
    if (!hit) {
      console.log(`MISSING: ${from} -${label}${synthetic ? '*' : ''}-> ${to}`);
      fail++;
    }
  }
  for (const s of ['Home', 'Payment', 'Setting', 'Profile', 'MyFlow', 'Inline']) {
    const n = graph.nodes.find((x) => x.id === s);
    if (!n) {
      console.log(`MISSING NODE: ${s}`);
      fail++;
    } else if (!n.file) {
      console.log(`NODE WITHOUT FILE: ${s}`);
      fail++;
    }
  }
  // component resolution for render-prop / inline-arrow registrations
  const myFlow = graph.nodes.find((n) => n.id === 'MyFlow');
  if (myFlow && !myFlow.file?.endsWith('MyFlowStack.tsx')) {
    console.log(`WRONG FILE for MyFlow: ${myFlow.file}`);
    fail++;
  }
  // hook precision: Home destructures goPayment/goHomePay but not goProfile —
  // its push must NOT be attributed to Home, even though the call sits inside
  // a nested onPress handler (a name Home's JSX mentions)
  if (graph.edges.some((e) => e.from === 'Home' && e.to === 'Profile' && e.label === 'push')) {
    console.log('FALSE POSITIVE: Home -push-> Profile (unused hook function attributed)');
    fail++;
  }
  if (!graph.edges.some((e) => e.from === '(useCheckout.ts)' && e.to === 'Profile' && e.label === 'push')) {
    console.log('MISSING: unused hook function should fall to the pseudo-node');
    fail++;
  }
  // deeplink: Home -navigate-> Payment exists both in HomeScreen.tsx and via
  // the hook's goHomePay — the representative call site must be the screen's
  // own file so the arrow-label jump lands in HomeScreen
  const homeNav = graph.edges.find((e) => e.from === 'Home' && e.to === 'Payment' && e.label === 'navigate');
  if (!homeNav?.file?.endsWith('HomeScreen.tsx')) {
    console.log(`WRONG CALL SITE for Home -navigate-> Payment: ${homeNav?.file}`);
    fail++;
  }
  // deep highlight map: PayButton.tsx should map to the Payment screen
  const payButtonEntry = Object.entries(graph.fileScreens ?? {}).find(([f]) => f.endsWith('PayButton.tsx'));
  if (!payButtonEntry || !payButtonEntry[1].includes('Payment')) {
    console.log('MISSING fileScreens mapping for deep component PayButton.tsx -> Payment');
    fail++;
  }
  // barrel-file precision: Setting imports useTheme from the hooks barrel —
  // it must NOT receive edges from useCheckout.ts's functions
  if (graph.edges.some((e) => e.from === 'Setting' && e.file?.endsWith('useCheckout.ts'))) {
    console.log('FALSE POSITIVE: Setting attributed a useCheckout call via the barrel');
    fail++;
  }
  // real-world regression (v0.3.1): multi-flow hook consumed through a
  // viewModel bridge. startDistFlow's navigate must attribute ONLY to the
  // screen whose chain mentions it (Ai via useAiBridge), never to a screen
  // consuming a different flow of the same hook (Card via useOtherConsumer).
  const distSources = graph.edges
    .filter((e) => e.to === 'Profile' && e.file?.endsWith('useFlow.ts'))
    .map((e) => e.from)
    .sort();
  if (JSON.stringify(distSources) !== JSON.stringify(['Ai'])) {
    console.log(`WRONG SOURCES for useFlow startDistFlow: ${JSON.stringify(distSources)} (expected ['Ai'])`);
    fail++;
  }
  const otherSources = graph.edges
    .filter((e) => e.to === 'Inline' && e.file?.endsWith('useFlow.ts'))
    .map((e) => e.from)
    .sort();
  // Deep chains (hook -> consumer-hook -> component -> screen = 3 hops) are
  // beyond the default attribution depth of 2 — Deep must not appear.
  if (JSON.stringify(otherSources) !== JSON.stringify(['Card'])) {
    console.log(`WRONG SOURCES for useFlow startOtherFlow: ${JSON.stringify(otherSources)} (expected ['Card'], depth cap should exclude 'Deep')`);
    fail++;
  }
  // negative checks: JS built-ins must not produce nodes/edges
  if (graph.nodes.some((n) => n.id === 'name')) { console.log('FALSE POSITIVE: node "name"'); fail++; }
  if (graph.nodes.some((n) => n.id === 'something')) { console.log('FALSE POSITIVE: node "something"'); fail++; }
  if (graph.edges.some((e) => e.file?.includes('format.ts'))) { console.log('FALSE POSITIVE: edge from format.ts'); fail++; }

  console.log(fail ? `\n${fail} FAILURE(S)` : '\nALL CHECKS PASSED');
  process.exit(fail ? 1 : 0);
})();
