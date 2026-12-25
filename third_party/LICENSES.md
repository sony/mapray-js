# LICENCES

`mapray-js` depends on the following open source software packages.

* [Mapbox-gl-js](#Mapbox-gl-js)
* [three.js](#threejs)
* [Khronos glTF Sample Renderer](#khronos-gltf-sample-renderer)
* [hdrpng.js](#hdrpngjs)
* [localForage](#localForage)
* [tslib](#tslib)
* [stb_dxt](#stb_dxt)
* [etcpak](#etcpak)
* [Draco](#draco)
* [meshoptimizer](#meshoptimizer)
* [Basis Universal](#basis-universal)
* [Emscripten](#emscripten)
* [spz](#spz)

The atmosphere shaders are based on the following research:

* [Hillaire 2020 — Sky and Atmosphere Rendering](#hillaire-2020)
* [Bruneton 2017 — Precomputed Atmospheric Scattering (BSD-3-Clause)](#bruneton-2017)
* [Frostbite 2015 — Volumetric Rendering](#frostbite-2015)

The following shaders include third-party code:

* [GPU Gems 3 — Volumetric Light Scattering (NVIDIA sample code)](#gpu-gems-3-volumetric-light-scattering)
* [BakingLab — ACES filmic fit (MIT)](#bakinglab-aces-filmic-fit)
* [GPU Gems 2 — Accurate Atmospheric Scattering (Sean O'Neil, BSD)](#gpu-gems-2-accurate-atmospheric-scattering)
* [Khronos PBR Neutral (Apache-2.0)](#khronos-pbr-neutral)
* [Khronos glTF Sample Renderer (Apache-2.0)](#khronos-gltf-sample-renderer)

## [Mapbox-gl-js](https://github.com/mapbox/mapbox-gl-js)
version: 1.13.3
```
Contains code from mapbox-gl-js v1.13 and earlier

Version v1.13 of mapbox-gl-js and earlier are licensed under a BSD-3-Clause license

Copyright (c) 2020, Mapbox
Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
* Neither the name of Mapbox GL JS nor the names of its contributors
  may be used to endorse or promote products derived from this software
  without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.


-------------------------------------------------------------------------------

Contains code from glfx.js

Copyright (C) 2011 by Evan Wallace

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
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

--------------------------------------------------------------------------------

Contains a portion of d3-color https://github.com/d3/d3-color

Copyright 2010-2016 Mike Bostock
All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation
and/or other materials provided with the distribution.

* Neither the name of the author nor the names of contributors may be used to
endorse or promote products derived from this software without specific prior
written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```


## [three.js](https://github.com/mrdoob/three.js)

```
The MIT License

Copyright © 2010-2026 three.js authors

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
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```


## [Khronos glTF Sample Renderer](https://github.com/KhronosGroup/glTF-Sample-Renderer)
version: 1.1.0

Copyright The Khronos Group Inc.
License: Apache License 2.0. The full Apache License 2.0 text is included in
this file.


## [hdrpng.js](https://github.com/enkimute/hdrpng.js)

Portions of the Radiance HDR RGBE loader are derived from hdrpng.js.

```
MIT License

Copyright (c) 2017 enki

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


## [localForage](https://localforage.github.io/localForage/)
version: 1.10.0
```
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
      boilerplate notice, with the fields enclosed by brackets "{}"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright 2014 Mozilla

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


## [tslib](https://github.com/Microsoft/tslib)
version: 2.2.0
```
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```


## [stb_dxt](https://github.com/nothings/stb)
version: 1.12

```
This software is available under 2 licenses -- choose whichever you prefer.
------------------------------------------------------------------------------
ALTERNATIVE A - MIT License
Copyright (c) 2017 Sean Barrett
Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies
of the Software, and to permit persons to whom the Software is furnished to do
so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
------------------------------------------------------------------------------
ALTERNATIVE B - Public Domain (www.unlicense.org)
This is free and unencumbered software released into the public domain.
Anyone is free to copy, modify, publish, use, compile, sell, or distribute this
software, either in source code form or as a compiled binary, for any purpose,
commercial or non-commercial, and by any means.
In jurisdictions that recognize copyright laws, the author or authors of this
software dedicate any and all copyright interest in the software to the public
domain. We make this dedication for the benefit of the public at large and to
the detriment of our heirs and successors. We intend this dedication to be an
overt act of relinquishment in perpetuity of all present and future rights to
this software under copyright law.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```


## [etcpak](https://github.com/wolfpld/etcpak)
version: 3d716e1550023dc5ff8b602636af8b76584e0b66

```
etcpak, an extremely fast ETC compression utility (https://github.com/wolfpld/etcpak)

Copyright (c) 2013-2026, Bartosz Taudul <wolf@nereid.pl>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * Neither the name of the <organization> nor the
      names of its contributors may be used to endorse or promote products
      derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL <COPYRIGHT HOLDER> BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```


## [Draco](https://github.com/google/draco)
version: 1.5.6

Copyright 2016 The Draco Authors.

The JavaScript glue is modified from the draco3d 1.5.6 decoder: Node.js loading is removed and it is exported as an ES module.

Licensed under the Apache License, Version 2.0. The full text of the license is
reproduced in the [localForage](#localForage) section above.


## [Emscripten](https://github.com/emscripten-core/emscripten)

```
Emscripten is available under 2 licenses, the MIT license and the
University of Illinois/NCSA Open Source License.

Both are permissive open source licenses, with little if any
practical difference between them.

The reason for offering both is that (1) the MIT license is
well-known, while (2) the University of Illinois/NCSA Open Source
License allows Emscripten's code to be integrated upstream into
LLVM, which uses that license, should the opportunity arise.

The full text of both licenses follows.

==============================================================================

Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.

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
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

==============================================================================

Copyright (c) 2010-2014 Emscripten authors, see AUTHORS file.
All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the
"Software"), to deal with the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

    Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimers.

    Redistributions in binary form must reproduce the above
    copyright notice, this list of conditions and the following disclaimers
    in the documentation and/or other materials provided with the
    distribution.

    Neither the names of Mozilla,
    nor the names of its contributors may be used to endorse
    or promote products derived from this Software without specific prior
    written permission.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE CONTRIBUTORS OR COPYRIGHT HOLDERS BE LIABLE FOR
ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS WITH THE SOFTWARE.
```

---

## [meshoptimizer](https://github.com/zeux/meshoptimizer)
version: 1.3.0

```
MIT License

Copyright (c) 2016-2026 Arseny Kapoulkine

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

---

## [Basis Universal](https://github.com/BinomialLLC/basis_universal)
version: the WebAssembly transcoder bundled with three.js 0.186.0 (`examples/jsm/libs/basis`)

Copyright (C) 2019-2024 Binomial LLC

License: Apache License 2.0. The full Apache License 2.0 text is included in
this file. The transcoder embeds the Zstandard decoder:

```
Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

 * Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

 * Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

 * Neither the name Facebook, nor Meta, nor the names of its contributors may
   be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```


## [spz](https://github.com/nianticlabs/spz)
version: commit d5abdee9b37c, built into the `spz` WebAssembly module

```
MIT License

Copyright (c) 2024-2026 Niantic Labs
Copyright (c) 2025-2026 Adobe Inc.
Copyright (c) 2026 Niantic Spatial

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

The WebAssembly module embeds zlib 1.4:

```
Copyright (C) 1995-2026 Jean-loup Gailly and Mark Adler

This software is provided 'as-is', without any express or implied
warranty.  In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.

Jean-loup Gailly        Mark Adler
jloup@gzip.org          madler@alumni.caltech.edu
```

It also embeds Zstandard 1.5.6. The license text of Zstandard is
reproduced in the [Basis Universal](#basis-universal) section above.


## Shader Algorithmic References


## Hillaire 2020

Sébastien Hillaire,
"A Scalable and Production Ready Sky and Atmosphere Rendering Technique",
Eurographics Symposium on Rendering (EGSR) 2020.

https://sebh.github.io/publications/egsr2020.pdf


## Bruneton 2017

Eric Bruneton,
"Precomputed Atmospheric Scattering" (updated 2017).
BSD-3-Clause License.

https://github.com/ebruneton/precomputed_atmospheric_scattering

```
Copyright (c) 2017 Eric Bruneton
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in
   the documentation and/or other materials provided with the
   distribution.
3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived
   from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDER AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,
BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```


## Frostbite 2015

Sébastien Hillaire,
"Physically Based and Unified Volumetric Rendering in Frostbite",
SIGGRAPH 2016 Course: Physically Based Shading in Theory and Practice.

https://www.ea.com/frostbite/news/physically-based-unified-volumetric-rendering-in-frostbite



## GPU Gems 3 (Volumetric Light Scattering)

This software contains source code provided by NVIDIA Corporation, originating from the sample code for *GPU Gems 3*, Chapter 13 "Volumetric Light Scattering as a Post-Process" by Kenny Mitchell.

Copyright (c) 2007 NVIDIA Corporation. All rights reserved.

**NVIDIA Statement on the Software:**
The source code provided is freely distributable, so long as the NVIDIA header remains unaltered and user modifications are detailed.

**No Warranty.** THE SOFTWARE AND ANY OTHER MATERIALS PROVIDED BY NVIDIA TO USER HEREUNDER ARE PROVIDED "AS IS." NVIDIA DISCLAIMS ALL WARRANTIES, EXPRESS, IMPLIED OR STATUTORY, INCLUDING BUT NOT LIMITED TO ANY IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT.

**Limitation of Liability.** NVIDIA SHALL NOT BE LIABLE TO ANY USER FOR ANY INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, PUNITIVE, OR CONSEQUENTIAL DAMAGES, INCLUDING BUT NOT LIMITED TO LOSS OF PROFITS OR REVENUE, DATA, OR USE, INCURRED BY USER, WHETHER IN AN ACTION IN CONTRACT OR TORT, OR OTHERWISE, EVEN IF NVIDIA HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.

**Modifications made by Mapray:**
- Ported from the original HLSL/Cg sample to GLSL ES / WebGL.
- Renamed variables to match the project's snake_case conventions (e.g., `sunScreenSpace` to `u_sun_screen_pos`).
- Added per-pixel IGN jitter of the sample comb (removes fence-post ghosting).
- Added a radial source mask around the sun position (excludes bright non-sun sources such as water speculars).

**File:** `packages/mapray/src/shader/sun_shafts.frag`


## BakingLab (ACES filmic fit)

Matt Pettineo (MJP) / Stephen Hill,
"BakingLab" — ACES filmic tone mapping curve approximation
(`ACESFitted`: input/output matrices and rational polynomial fit of the
ACES RRT+ODT, credited to Stephen Hill "@self_shadow").

https://github.com/TheRealMJP/BakingLab

```
MIT License

Copyright (c) 2016 MJP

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


## GPU Gems 2 (Accurate Atmospheric Scattering)

Sean O'Neil, *GPU Gems 2*, Chapter 16 "Accurate Atmospheric Scattering".

https://developer.nvidia.com/gpugems/GPUGems2/gpugems2_chapter16.html

**File:** `packages/mapray/src/shader/sun.vert`

```
Copyright (c) 2000, Sean O'Neil
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.
* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.
* Neither the name of this project nor the names of its contributors
  may be used to endorse or promote products derived from this software
  without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```


## Hash without Sine

Dave Hoskins, "Hash without Sine", Shadertoy.

https://www.shadertoy.com/view/4djSRW

```
The MIT License

Copyright (c) 2014 David Hoskins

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


## Interleaved Gradient Noise

Jorge Jimenez,
"Next Generation Post Processing in Call of Duty: Advanced Warfare",
SIGGRAPH 2014 Course: Advances in Real-Time Rendering in Games.

https://advances.realtimerendering.com/s2014/index.html


## GPU Gems 1 (Effective Water Simulation from Physical Models)

Mark Finch (Cyan Worlds),
"Effective Water Simulation from Physical Models",
GPU Gems 1, Chapter 1, NVIDIA, 2004.

https://developer.nvidia.com/gpugems/gpugems/part-i-natural-effects/chapter-1-effective-water-simulation-physical-models


## Ocean wave spectra

Jerry Tessendorf, "Simulating Ocean Water", SIGGRAPH Course Notes.

O. M. Phillips,
"The equilibrium range in the spectrum of wind-generated waves",
Journal of Fluid Mechanics, 1958.

W. J. Pierson & L. Moskowitz,
"A proposed spectral form for fully developed wind seas",
Journal of Geophysical Research, 1964.

K. Hasselmann et al.,
"Measurements of wind-wave growth and swell decay during the Joint North Sea
Wave Project (JONSWAP)", 1973.

H. Mitsuyasu et al.,
"Observations of the Directional Spectrum of Ocean Waves Using a Cloverleaf
Buoy", Journal of Physical Oceanography, 1975.

D. E. Hasselmann, M. Dunckel & J. A. Ewing,
"Directional Wave Spectra Observed during JONSWAP 1973",
Journal of Physical Oceanography, 1980.

E. C. Monahan & I. O'Muircheartaigh,
"Optimal Power-Law Description of Oceanic Whitecap Coverage Dependence on Wind
Speed", Journal of Physical Oceanography, 1980.

C. Cox & W. Munk,
"Measurement of the Roughness of the Sea Surface from Photographs of the Sun's
Glitter", Journal of the Optical Society of America, 1954.


## Surface and volume scattering

B. Walter, S. R. Marschner, H. Li & K. E. Torrance,
"Microfacet Models for Refraction through Rough Surfaces",
Eurographics Symposium on Rendering, 2007.

E. Heitz,
"Understanding the Masking-Shadowing Function in Microfacet-Based BRDFs",
Journal of Computer Graphics Techniques, 2014.

C. Schlick,
"An Inexpensive BRDF Model for Physically-based Rendering",
Computer Graphics Forum, 1994.

J. A. Fdez-Aguera,
"A Multiple-Scattering Microfacet Model for Real-Time Image-Based Lighting",
Journal of Computer Graphics Techniques, 2019.

https://jcgt.org/published/0008/01/03/

Brian Karis,
"Real Shading in Unreal Engine 4",
SIGGRAPH 2013 Course: Physically Based Shading in Theory and Practice.

http://blog.selfshadow.com/publications/s2013-shading-course/karis/s2013_pbs_epic_notes_v2.pdf

L. G. Henyey & J. L. Greenstein,
"Diffuse radiation in the Galaxy",
Astrophysical Journal, 1941.


## Distance transform

Richard Mitton, "Signed Distance Fields" (8SSEDT), 2009.

http://www.codersnotes.com/notes/signed-distance-fields/


## Cellular noise

Steven Worley,
"A Cellular Texture Basis Function",
SIGGRAPH 1996.


## Project PLATEAU 3D city model

Ministry of Land, Infrastructure, Transport and Tourism, Project PLATEAU.
Copyright in the 3D city models belongs to the local governments that provide them.
Government of Japan Standard Terms of Use (Version 1.0). The Ministry permits use under CC BY 4.0.

https://www.mlit.go.jp/plateau/site-policy/


## Arakawa downstream GIS open data

Ministry of Land, Infrastructure, Transport and Tourism, Kanto Regional Development
Bureau, Arakawa-Karyu River Office. Government of Japan Standard Terms of Use 2.0,
compatible with CC BY 4.0.

https://gis-opendata-arage.hub.arcgis.com/


## Khronos glTF Sample Assets: animation

Sample glTF models that examples/animation/gltf_animation.html reads at run time
from the KhronosGroup/glTF-Sample-Assets repository.

https://github.com/KhronosGroup/glTF-Sample-Assets

- Fox - © 2014, PixelMannen (model, CC0 1.0). © 2014, tomkranis (rigging and animation, CC BY 4.0).
  © 2017, @AsoboStudio and @scurest (glTF conversion, CC BY 4.0).
- MorphStressTest - © 2021, Analytical Graphics, Inc. Model by Ed Mackey (CC BY 4.0).
- InterpolationTest - Khronos (CC0 1.0).
- AnimatedMorphCube - Microsoft (CC0 1.0).

Creative Commons Attribution 4.0 International (CC BY 4.0).
https://creativecommons.org/licenses/by/4.0/

Creative Commons Zero v1.0 Universal (CC0 1.0).
https://creativecommons.org/publicdomain/zero/1.0/


## Khronos glTF Sample Models

test-data/scene-graph/flight-helmet-lenses/FlightHelmet_Materials_LensesMat_BaseColor.ktx2 and
FlightHelmet_Materials_LensesMat_Normal.ktx2 are copied unchanged from 2.0/FlightHelmet (glTF-KTX-BasisU),
and the files in test-data/scene-graph/animated-morph-cube are copied unchanged from 2.0/AnimatedMorphCube,
in the KhronosGroup/glTF-Sample-Models repository.

https://github.com/KhronosGroup/glTF-Sample-Models

- AnimatedMorphCube - Microsoft.
- FlightHelmet - Microsoft.

Dedicated to the public domain under Creative Commons Zero v1.0 Universal (CC0 1.0).
https://creativecommons.org/publicdomain/zero/1.0/


## Khronos glTF Sample Assets

Sample glTF models that examples/scene_graph/pbr_gallery.html and
material_hook_gltf_effects.html read at run time
from the KhronosGroup/glTF-Sample-Assets repository.

https://github.com/KhronosGroup/glTF-Sample-Assets

- Suzanne - Norbert Nopper.
- BoomBox - Microsoft.
- ToyCar - Guido Odendahl, Eric Chadwick.
- WaterBottle - Microsoft.
- SciFiHelmet - Michael Pavlovic, Norbert Nopper.

Dedicated to the public domain under Creative Commons Zero v1.0 Universal (CC0 1.0).
https://creativecommons.org/publicdomain/zero/1.0/


## Khronos glTF Sample Assets: Car Concept

examples/scene_graph/optimize_lod_and_culling.html reads Car Concept at run time from the
KhronosGroup/glTF-Sample-Assets repository. The glb files in examples/data/car-concept-lod/
are simplified versions of it and a box, made with examples/data/car-concept-lod/make-lod.mjs
(interior and other hidden parts removed, meshes merged and simplified, textures removed).

https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept

© 2024, Darmstadt Graphics Group GmbH. Model and textures by Eric Chadwick.
Licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).
https://creativecommons.org/licenses/by/4.0/

The Khronos and 3D Commerce logos on the model © 2015 and © 2017, Khronos Group,
used under the Khronos Legal Mark Usage Guidelines.


## USGS earthquake catalog

examples/data/earthquakes/earthquakes.json, read by examples/scene_graph/gis_earthquakes.html,
lists the earthquakes of magnitude 4.5 or more from 2025-11-01 to 2026-10-31 in the catalog of the
U.S. Geological Survey, Earthquake Hazards Program, made with examples/data/earthquakes/fetch-usgs.mjs.

https://earthquake.usgs.gov/fdsnws/event/1/

U.S. Geological Survey information is in the public domain.
https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits


## Toei bus GTFS-JP

examples/data/toei-bus/toei-bus.json, read by examples/scene_graph/gis_toei_bus.html,
is the weekday timetable of 2026-11-09 for the Toei bus trips that stop in Minato, Tokyo, made from the
Toei bus GTFS-JP data (feed version 20261108_030809) with examples/data/toei-bus/make-toei-bus.mjs.

Source: Bureau of Transportation, Tokyo Metropolitan Government / Association for Open Data of Public Transportation
(東京都交通局・公共交通オープンデータ協議会)
https://ckan.odpt.org/dataset/b_bus_gtfs_jp-toei

Licensed under the Creative Commons Attribution 4.0 International License (CC BY 4.0).
https://creativecommons.org/licenses/by/4.0/


## Kenney assets

examples/data/trail-run/runner.glb, read by examples/showcase/trail_run.html, is made with
examples/data/trail-run/make-runner.py from Kenney "Animated Characters Protagonists"
(characterMedium, the run and idle animations, and the skaterMaleA skin).
https://kenney.nl/assets/animated-characters-protagonists

examples/data/trail-run/props/ (tent_detailedOpen.glb, campfire_stones.glb, log_stack.glb,
tree_pineTallA.glb, tree_pineDefaultA.glb) are copied unchanged from Kenney "Nature Kit".
https://kenney.nl/assets/nature-kit

Created by Kenney (www.kenney.nl). Licensed under Creative Commons Zero (CC0).
http://creativecommons.org/publicdomain/zero/1.0/


## Passenger jet

examples/data/passenger-jet/passenger_jet.glb, read by examples/scene_graph/load_external_models.html,
is made from the CC0 passenger jet model (passengerjet_gear_down.blend) with
examples/data/passenger-jet/make-passenger-jet.py (airline livery removed, PBR materials added, scaled to full size).

https://opengameart.org/content/jet-airplane

Dedicated to the public domain under Creative Commons Zero v1.0 Universal (CC0 1.0).
https://creativecommons.org/publicdomain/zero/1.0/


## Khronos PBR Neutral

Khronos Group, "PBR Neutral" tone mapping.

https://github.com/KhronosGroup/ToneMapping

Copyright 2024 The Khronos Group Inc.
Licensed under the Apache License, Version 2.0. The full text of the license is
reproduced in the [localForage](#localForage) section above.


## Bloom and ocean BRDF references

J. Jimenez,
"Next Generation Post Processing in Call of Duty: Advanced Warfare",
SIGGRAPH 2014.

E. Bruneton, F. Neyret, N. Holzschuch,
"Real-time Realistic Ocean Lighting using Seamless Transitions from Geometry to BRDF",
Computer Graphics Forum, 2010.
