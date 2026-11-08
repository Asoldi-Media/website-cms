/** Command-line flags shared by the admin smoke and the preset seeder. */

/** `--name value` pairs. A flag without a value is `'true'`. */
export function parseArgs(argv) {
  return Object.fromEntries(argv.reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
    return acc;
  }, []));
}

/** Smoke options with the defaults from the script's help. */
export function smokeOptions(argv, { cpus = 1 } = {}) {
  const args = parseArgs(argv);
  const list = (value, fallback) => String(value || fallback).split(',').map((s) => s.trim()).filter(Boolean);
  const jobs = args.jobs && args.jobs !== 'true' ? Number(args.jobs) : Math.min(4, Math.max(1, cpus >> 1));
  return {
    args,
    presets: !args.preset || args.preset === 'all' || args.preset === 'true' ? 'all' : list(args.preset),
    widths: list(args.widths, '1440,390').map(Number),
    jobs: Number.isFinite(jobs) && jobs > 0 ? jobs : 1,
    axeWidths: list(args['axe-widths'], '1440,390').map(Number),
    flows: args['no-flows'] !== 'true',
    gallery: args['no-gallery'] !== 'true',
    baseline: args.baseline && args.baseline !== 'true' ? args.baseline : '',
    shrinkPending: args['shrink-pending'] === 'true',
    out: args.out && args.out !== 'true' ? args.out : '',
    port: Number(args.port || 4700),
    modules: args.modules && args.modules !== 'true' ? args.modules : '',
    cdp: args.cdp && args.cdp !== 'true' ? args.cdp : '',
    publicHost: args['public-host'] && args['public-host'] !== 'true' ? args['public-host'] : '',
  };
}

/**
 * Why --shrink-pending may not run with these options, or ''. A listed count only means something when every
 * preset was scanned at every width the file covers: a subset sees routes behind a locked menu as clean.
 */
export function shrinkRefusal(options) {
  if (!options.shrinkPending) return '';
  if (options.presets !== 'all') return '--shrink-pending needs --preset all';
  const widths = options.widths || [];
  if (![1440, 390].every((w) => widths.includes(w) && (options.axeWidths || []).includes(w))) return '--shrink-pending needs --widths and --axe-widths to cover 1440 and 390';
  return '';
}
