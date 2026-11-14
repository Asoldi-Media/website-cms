# Media metadata

An upload can store `credit`, `caption`, `source` (`upload`, `client`, `stock` or `generated`), `rightsConfirmed` and the width and height read from the first 64KB of the file. `imageSize` reads PNG, JPEG (baseline and progressive, APP and EXIF skipped), WebP (VP8, VP8L and VP8X), GIF and SVG. A short or broken header returns null and does not throw. SVG uses `width` and `height` when both resolve (`px`, `in`, `cm`, `mm`, `pt`, `pc`); `em`, `ex` and `%` do not. Otherwise it uses `viewBox`.

A missing field on an older index row is shown as an empty string or null. Listing does not rewrite the index.

`rightsConfirmed: true` on upload or `PATCH /api/cms/media/:name` stores `{ by, at }` from the signed-in user. `false` clears it. A client-supplied object is ignored. An upload without the tick stores null. The media picker asks the client to tick "Jeg har rett til å bruke bildet" before a file can be sent. A support session may upload without the tick. The media library page itself does not ask; that comes later. A request that is not signed in cannot set the field.

Picking an image copies `credit`, `width` and `height` into the product form and into a blog image block. The product save keeps width and height and drops credit. The blog save drops credit, width and height.
