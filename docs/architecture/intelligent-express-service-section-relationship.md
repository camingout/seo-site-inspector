# Intelligent Express Audit — service-section relationship contract

Status: design clarification for the approved site-type candidate rule

## Purpose

Define the second qualification path for the `service` site-type candidate:

- one qualifying `service_detail` page;
- independent site-level service-provider evidence; and
- a distinct, observed service-section relationship.

This contract clarifies what the third item means. It does not implement site-type qualification or classifier scoring.

## Qualifying service-section relationship

A service-section relationship is established only when all of the following are true in the existing IEA snapshot:

1. A source page is distinct from the qualifying `service_detail` target page.
2. The source page is independently selected as `category_listing` with High or Medium confidence and passes all page-role hard gates.
3. The source page contains a coherent collection of service entries in its main content. The generic `category_listing` role alone is insufficient because it can also describe product or editorial listings.
4. At least one entry in that main-content collection has an explicit observed link relationship to the qualifying `service_detail` target. The relationship must resolve to an observed in-scope page using the existing `main_content_link_target` facts and observed-page inventory.
5. The service nature of the linked target is established by its independently selected `service_detail` role, not by the source page's URL slug, link text, global navigation, CSS, or visual structure.

The source page is therefore an independently evidenced service listing, not merely a page that happens to link to a service detail.

## Independent site-level provider evidence

The provider evidence must identify an eligible site-level `Organization` entity. A page-scoped `service_provider_entity` fact is useful only when its explicit identifier resolves to that eligible site entity under the existing extraction contract. A provider display name, name-only match, unresolved identifier, or `LocalBusiness` entity is not sufficient.

The provider fact and the service-section relationship are separate requirements. Neither can substitute for the other.

## Rejected shortcuts

The following do not establish the relationship:

- homepage or arbitrary page links to a service detail;
- a generic `category_listing` without service-entry evidence;
- a service-looking URL or slug by itself;
- links found only in global navigation, header, or footer;
- link text alone;
- unobserved, out-of-scope, or invalid targets;
- a relationship inferred by fetching a counterpart or expanding the crawl.

## Snapshot and budget boundaries

All evidence must already exist in the selected IEA snapshot. Relationship resolution remains a pure join over extracted facts and observed page URLs. It must not fetch pages, retry requests, expand crawl scope, or exceed the 25-distinct-HTML-URL selection limit. If the source page or target page is absent from the snapshot, this relationship is not established.

## Calibration cases required before qualification implementation

1. **Positive:** a qualifying service detail, an independently qualifying service listing page with a coherent main-content collection, an observed main-content link from that listing to the detail, and explicit provider identity resolving to an eligible site-level Organization. The service candidate may qualify through this second path.
2. **Arbitrary-link negative:** a homepage or unrelated page links to a qualifying service detail; no service-section relationship is established.
3. **Generic-listing negative:** a product or editorial `category_listing` links to a service detail but has no independent service-entry evidence; no service-section relationship is established.
4. **Navigation-only negative:** the only link to the service detail is in global navigation or site chrome; no relationship is established.
5. **Snapshot negative:** the target is not observed in the snapshot, is out of scope, or is invalid; no relationship is established.
6. **Provider negative:** the listing relationship exists but provider identity is name-only, unresolved, or otherwise ineligible; the second qualification path remains incomplete.

## Non-goals

This clarification adds no page role such as `service_listing`, no new numeric score, no evidence weights or penalties, and no automatic classifier behavior. It does not alter the approved site-type thresholds, page-role hard gates, Technical Health Score, crawler, persistence, database, or report UI. Implementation of site-type qualification remains gated on fixture review and explicit approval of any remaining calibration decisions.

## Current snapshot evidence gap

The current stored page model does not yet expose enough information to verify item 3 above. `ParsedMainContent` currently stores the main landmark flag, headings, links, and extraction completeness. It does not preserve collection-item boundaries, associate a particular link with a particular listing entry, or identify a main-content entry as a Service independently of its target page.

The existing `main_content_link_target` fact proves only that a link target was extracted from the source page's main content. It does not prove that the link belongs to a coherent service-entry collection. Likewise, a generic `category_listing` role does not distinguish service listings from product or editorial listings.

Therefore, the positive calibration case is a target contract, not something the current snapshot can yet establish. Do not implement the second service qualification path by treating any main-content link, link text, a count of links, or a generic listing role as proof of a service collection.

A separate extraction contract and fixture-backed evidence representation are required before this relationship can be evaluated. That work must use semantic/content evidence already captured during the existing crawl, preserve source observation provenance, and remain read-only during IEA. The exact representation and admissible evidence source remain open design decisions; this document does not choose between structured collection data and visible main-content collection evidence.

Until that contract is approved and implemented, the second service qualification path must remain unavailable rather than inferred. The first path based on two distinct qualifying `service_detail` pages is unaffected.
