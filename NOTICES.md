# Notices

This project contains code and artwork by others. This page names each piece, where it comes from and its licence. Each of these licences covers its own piece and nothing else. Their texts are at the end. What was made for this project is under the MIT License, in the file LICENSE.

## In this repository

### Liquid Glass UI

The glass buttons, tabs, sliders and notices.

- Licence: MIT License. Copyright (c) 2026 Bilal Abdullah Gürşen
- Source: <https://github.com/bilalgursen/liquid-glass>
- Files: `web/src/components/liquid-glass/`

Its code names six works that parts of it come from. They are next in this list.

### Glisse

How the glass bends what lies under its edge.

- Licence: MIT License. Copyright (c) 2026 Kelvin Zhang
- Source: <https://github.com/0kzh/glisse>
- Part of: `web/src/components/liquid-glass/{engine.ts,glass-layer.tsx}`

### liquid-glass by Glass HQ

The light on the glass, its pull under a finger, and the menu that grows out of a button.

- Licence: MIT License. Copyright (c) 2026 Glass HQ
- Source: <https://github.com/Glass-HQ/liquid-glass>
- Part of: `web/src/components/liquid-glass/engine.ts`

### Liquid Glass Studio

How two pieces of glass run into one another.

- Licence: MIT License. Copyright (c) 2024 Charles Yin
- Source: <https://github.com/iyinchao/liquid-glass-studio>
- Part of: `web/src/components/liquid-glass/engine.ts`

### Distortion Waves

The wave that crosses a page.

- Licence: MIT License. Copyright (c) 2026 Jakub Antalik
- Source: <https://github.com/Jakubantalik/Libraries.dev>
- Part of: `web/src/components/liquid-glass/{glass-wave-model.ts,glass-wave-renderer.ts,glass-sweep.ts}`

### glimm

How a page leans in before a wave crosses it.

- Licence: MIT License. Copyright (c) 2026 Noman Ijaz
- Source: <https://glimm.dev>
- Part of: `web/src/components/liquid-glass/{glass-gather.ts,glass-sweep.ts}`

### Spinning counter by Transitions.dev

The digits that roll in the badges of the navigation.

- Licence: Transitions.dev License. Copyright (c) 2026 Jakub Antalik / Transitions.dev
- Source: <https://transitions.dev/detail.html?t=spinning-counter>
- Part of: `web/src/components/liquid-glass/glass-counter.tsx`

You may use it, change it and ship it in a product of your own, free of charge. You may not publish its library, or a large part of it, as a library of your own. That stays so whatever licence the code around it has.

### Fluid Functionalism

Buttons, tabs, menus, tables and the message list, and how they move.

- Licence: MIT License. Copyright (c) 2026 Micka Touillaud
- Source: <https://github.com/mickadesign/fluid-functionalism>
- Files: `web/src/components/ui/{badge,banner,button,chat-message,code-block,confirmation,dropdown,dropdown-search,dropdown-sub,file-thumbnail,input-message,menu-item,message-scroller,table,tabs,tooltip}.tsx`, `web/src/components/fluid-hover-highlight.tsx`, `web/src/hooks/{use-fluid-hover.ts,use-merge-split.tsx}`, `web/src/lib/{elevated,fluid-provider,icon-context,key-cap,shape-context,size-context,surface-context}.tsx`, `web/src/lib/{font-weight,omit,popup,springs,surface-classes,type-scale}.ts`
- Part of: `web/src/components/FluidLabel.tsx`, `web/src/index.css`

### Lina

The scroll area, as Fluid Functionalism changed it.

- Licence: MIT License. Copyright (c) 2025 Sameer Singh
- Source: <https://github.com/SameerJS6/lina>
- Files: `web/src/components/ui/scroll-area.tsx`, `web/src/hooks/use-touch-primary.tsx`

### Logos of tools and plans

Each logo belongs to the company it names, and the licence of the code around it does not cover it. It is shown only next to the name of that company's tool or plan. It does not say that the company supports this project or takes part in it. Several companies ask for permission before their logo is used.

- Files: `web/src/components/logos/`

`SOURCES.md` in that folder says for each logo where it comes from, what its company asks for and what was changed.

### The file of the Jira logo

The default colours are written into the file. Nothing else was changed.

- Licence: Apache License 2.0. Copyright 2019 Atlassian Pty Ltd
- Source: <https://www.npmjs.com/package/@atlaskit/logo>
- Files: `web/src/components/logos/files/jira.svg`

### The files of the fx, Kiro, Muse and Pi logos

T3 Code draws them. Here the same shapes and colours are files.

- Licence: MIT License. Copyright (c) 2026 T3 Tools Inc.
- Source: <https://github.com/pingdotgg/t3code>
- Files: `web/src/components/logos/files/{fx,fx-dark,kiro,muse,pi,pi-dark}.svg`

### QR Code generator

The code that a phone scans follows the construction of this generator. The reader in its test walks the squares the same way.

- Licence: MIT License. Copyright (c) 2026 Project Nayuki
- Source: <https://www.nayuki.io/page/qr-code-generator-library>
- Files: `server/src/access/qr.ts`
- Part of: `server/src/__tests__/qr-reader.ts`

### mulberry32

The source of random numbers in the script that measures a very large inbox. Tommy Ettinger wrote it and gave it to the public domain, so no text comes with it.

- Licence: CC0 1.0 Universal
- Source: <https://gist.github.com/tommyettinger/46a874533244883189143505d203312c>
- Part of: `scripts/lib/large-inbox.mjs`

## Fetched by an install

### Geist and Geist Mono

The typefaces of the app.

- Licence: SIL Open Font License 1.1. Copyright 2024 The Geist Project Authors
- Source: <https://github.com/vercel/geist-font>
- Packages: `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`

### Lucide

The icons of the app.

- Licence: ISC License. Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
- Source: <https://github.com/lucide-icons/lucide>
- Package: `lucide-react`

### All other packages

An install fetches them from npm, and the command that sets dictation up fetches its own from PyPI. Each names its licence in its own folder. The speech model of dictation comes from Hugging Face and is under the MIT License.

## Made for this project

### The app icons

`pnpm icons` draws them from the logo in `packages/shared/src/brand.ts`.

- Files: `web/public/icon-192.png`, `web/public/icon-512.png`, `scripts/inside-t3/icons/`

### The picture in the README

`node scripts/readme-picture.mjs` takes it, with made-up people and projects.

- Files: `docs/inbox.webp`

### The pictures of T3 Code's window

`scripts/t3-builds/pictures.mjs` takes them, with made-up people and projects, in the app of T3 Code with its interface around the page.

- Licence: MIT License. Copyright (c) 2026 T3 Tools Inc.
- Source: <https://github.com/pingdotgg/t3code>
- Files: `scripts/t3-builds/pictures/`

## Licence texts

### MIT License

The line with the copyright of each piece is in its entry above, and belongs to this text.

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### ISC License

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### Apache License 2.0

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

### SIL Open Font License 1.1

```text
Copyright 2024 The Geist Project Authors (https://github.com/vercel/geist-font)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### Transitions.dev License

```text
Transitions.dev License
Copyright (c) 2026 Jakub Antalik / Transitions.dev

Summary: you (and any coding agent working for you) may use the transitions
and skills in this repository in unlimited personal and commercial projects,
modify them freely, and ship them to your users. The tooling is MIT. The one
restriction is that you may not redistribute the transitions library itself
as a competing product.

This repository contains two kinds of material under two licenses.

-------------------------------------------------------------------------------
1. Transitions and skills
-------------------------------------------------------------------------------

Covers: the transitions/ directory, the skills/ directory (including the
transitions-dev and transitions-polish agent skills), and every transition
snippet (CSS, React, TypeScript) published on transitions.dev.

Permission is granted, free of charge, to any person or automated agent
obtaining these transitions to:

  - use them in unlimited personal and commercial projects;
  - copy, paste, and modify them freely;
  - ship them to end users as part of your own product or website;
  - install and run the skills in any coding agent (Claude Code, Cursor,
    GitHub Copilot, Codex, Gemini CLI, and others) to apply the transitions
    to your code.

Restriction: you may not redistribute the library itself. You may not
repackage, resell, or publish the collection (or a substantial part of it) as
a competing transitions library, motion pack, or animation kit. Use the
transitions in your products, not as a product of their own.

Templates and themes: with a Pro, Business, or Lifetime plan you may use the
transitions inside templates, themes, starter kits, and UI kits that you sell
or give away, as long as (1) the transitions are part of a larger design, not
the main thing being sold; (2) the template includes only the transitions it
actually uses, not the library or a substantial part of it; and (3) the
transitions.dev comment in each transition's code is kept. Buyers of your
template may use those transitions as part of it. A motion or animation pack
whose main selling point is the transitions is not allowed.

Full terms: https://transitions.dev/terms.html

-------------------------------------------------------------------------------
Paid plans (Pro transitions and Agent features)
-------------------------------------------------------------------------------

The free transitions and skills in this repository need no plan, for anyone,
including companies. The paid plans cover the Pro transitions and the paid
Transitions Motion Agent features:

  - Pro: for solo builders and freelancers. Licenses one individual who
    pays for it personally, including work that individual delivers to
    their own clients as an independent freelancer.
  - Business: for companies and teams. Required when the Pro transitions or
    paid Agent features are used by or on behalf of a company or other
    organization, even by a single person (for example, one designer at a
    company). Each person using them needs a seat.

Which plan applies: if a company or organization pays for the plan, or
reimburses someone for it, the plan must be Business. A Pro plan paid for
with a company card, expensed, or bought for use at an employer is outside
the Pro license.

Once you have access under either plan, the use rights and the
redistribution restriction in section 1 apply to the Pro transitions too.

-------------------------------------------------------------------------------
2. Tooling: MIT License
-------------------------------------------------------------------------------

Covers: the agent/, cli/, cli-legacy/, refine/, build/, and scripts/
directories (including the transitions-agent and transitions-dev packages
and the Refine tool).

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

-------------------------------------------------------------------------------
Everything else
-------------------------------------------------------------------------------

The transitions.dev website design, branding, and logo are not covered by
either license above. All rights reserved.
```
