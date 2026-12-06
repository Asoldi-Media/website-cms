# Regulated shops

Dark by default: nothing here acts unless the site's `compliance` settings section says `regulated: true`. The section also takes `categories` (category names the site lists as regulated), `approvalRequired` (default true) and `authorisedClaims` (the site's own authorised wordings, at most 50 of 300 characters). The code is `server/regulated.js`.

## Products

A product is regulated when the owner flagged it (`PUT /api/cms/admin/compliance/products/:id { regulated }`), when one of its categories is listed in `categories`, or when its name, subtitle, description or list names a regulated substance from the committed lexicon.

A regulated product cannot be public (status `active`) without a sign-off. Creating or saving it as active answers `409 { code: "signoff-required" }` and writes nothing; draft saves are never refused. `POST /api/cms/admin/compliance/signoff { catalogHash, legalBasis }` is for the owner's own login only (rank admin, not staff, not an Asoldi support session: those get 403). `GET /api/cms/admin/compliance` gives the current `catalogHash`; a sign-off for another hash is refused with `409 catalog-changed`. The record holds the person's name, the time, the legal basis and one hash per product. A hash covers name, price, compare price, description, subtitle, list, categories, tags, variants and SEO title and description, not status or stock, so changing one of those voids the sign-off for that product. A scheduled job (`compliance.reconcile`, every minute) sets any public regulated product without a valid sign-off back to draft, which also covers an import or a data change that bypassed the admin.

A product text that carries a disease or cure phrase, or a health claim outside the register, cannot be published or signed (422 with the terms). A regulated substance name in the product itself is what the sign-off covers.

## Posts

On a regulated site a post that is asked to be scheduled or published is stored as pending with an approval request, whatever wrote it (the admin, a restore of a revision, the automatic local posts). Only the owner's own login approves (`POST /admin/posts/:id/approve`; others get 403). Saving an approved post with changed text, title, excerpt or taxonomy sends it back to pending. A scheduled post nobody approved is read as pending, so neither the scheduler nor any public endpoint publishes it.

## The claims check

`checkClaims` reads title, excerpt, categories, tags and text (markup removed). A regulated substance name or disease or cure wording is refused with the term listed. A health claim sentence passes only when it contains an authorised wording word for word (the built-in subset of the EU register plus `authorisedClaims`); a sentence that is close to an authorised wording but not equal, or that names a nutrient with a claim verb, fails. The word lists are the fallback lexicon of the hub's claims check (`POST /api/hub/claims/check`); this CMS does not call the hub for it. For a post the check runs when it leaves draft (submit, schedule, publish, approve); a draft may hold any text.

`POST /api/cms/admin/compliance/claims-check { texts }` runs the same check for the editors' claims banner (`client/panels/shared/ClaimsBanner.jsx`).

## Not in this version

The Meta conversion hook is not part of this version. The Maker's compliance sign-off record is not read by the CMS: the owner's sign-off here is the gate.
