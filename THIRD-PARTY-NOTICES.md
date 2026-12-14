# Third-party notices

Code that is vendored into this repository, with its licence. Each vendored component keeps
its own licence file next to it.

| Component | Version | Licence | Location | Notes |
|---|---|---|---|---|
| ical.js | 2.2.1 | MPL-2.0 (confirmed: `LICENSE` is the unmodified MPL-2.0 text; every source file carries the MPL header; no other licence bundled) | `src/vendor/ical.js/2.2.1/` | Unmodified `dist/ical.min.js` (ES module, 77 698 bytes, SHA-256 `6643f20634241dc040e02c2f10e3c48cf9bcda4b3180f4321a3d05a3a83dfe52`) plus `LICENSE` (SHA-256 `1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5`) and `SHA256SUMS`. Source: https://registry.npmjs.org/ical.js/-/ical.js-2.2.1.tgz (npm `dist.integrity` `sha512-yK/UlPbEs316igb/tjRgbFA8ZV75rCsBJp/hWOatpyaPNlgw0dGDmU+FoicOcwX4xXkeXOkYiOmCqNPFpNPkQg==`, shasum `f06fe9b32498d948893ec994e6964379dac6a907`), upstream https://github.com/kewisch/ical.js. MPL-2.0 is file-level copyleft: the vendored file stays unmodified and its source is available at the URL above. |
| UI icon sprite | adapted shapes | MIT (Feather) and ISC (Lucide) | `src/icons/ui.svg` | 55 stroke symbols on a 24-unit grid, taken from the redesign mockup. The mockup does not record where each path came from and several (for example the settings gear, the calendar, users, check-circle, more) are the Feather/Lucide shapes with rounded or simplified coordinates, so the notice below covers the whole sprite. It is not vendored code: the paths are edited copies. |

Runtime dependencies that are installed but not vendored (Radicale, bcrypt) are not listed here.

## Icon sprite licences

`src/icons/ui.svg` (see the table above) contains shapes adapted from Feather and Lucide.

**Feather** (MIT)

Copyright (c) 2013-2017 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions: the above copyright notice and
this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS
PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

**Lucide** (ISC)

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c)
for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS
IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL
DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT,
NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
