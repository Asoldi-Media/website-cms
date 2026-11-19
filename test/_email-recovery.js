/**
 * Helpers for the cart-recovery tests. The site's own scheduler may hold the email lease for a moment
 * (its catch-up tick at boot), so a test tick waits for the lease instead of reading `busy`.
 */

/** Run the email tick at `now`, waiting while another tick holds the lease. */
export async function tickAt(cms, now) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const result = await cms.emailEngine.tick({ now });
    if (result.reason !== 'busy') return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the email lease stayed busy');
}

/**
 * Stop the site's scheduler (its boot tick comes 10 seconds after the start) and wait for a tick in
 * progress, so a test that writes rows straight into the files is not raced by a tick of its own.
 */
export async function quietScheduler(cms) {
  cms.scheduler.stop();
  while (cms.scheduler.running()) await cms.scheduler.running().catch(() => {});
}
