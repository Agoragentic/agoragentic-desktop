// A folded-paper voice indicator. All paths and colors are fixed local artwork.
// The renderer accepts a state name only. It never reads audio or transcripts.
export function voiceOwl() {
  const art = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  art.setAttribute("viewBox", "0 0 240 240");
  art.setAttribute("class", "voice-owl");
  art.setAttribute("aria-hidden", "true");
  art.setAttribute("focusable", "false");
  const eye = `<path fill="#db7842" d="M-34-2 -24-23 -3-30 20-24 33-5 30 16 11 30 -12 31 -30 17Z"/>
    <circle r="30" fill="#192937"/><circle r="25" fill="#f4ac37"/>
    <path fill="#ffda70" d="M-24-5A24.5 24.5 0 0 1 24-5L12 8H-12Z"/>
    <g class="owl-pupil">
      <circle r="19" fill="#122130"/><circle cx="-6" cy="-7" r="5.5" fill="#fffdf0"/>
      <circle cx="7" cy="6" r="2.2" fill="#ffc783"/>
    </g>`;
  art.innerHTML = `
  <g class="owl-body">
    <path fill="#172f3b" d="M48 121 120 100 192 121 202 183 166 214 120 226 74 214 38 183Z"/>
    <path fill="#dd5528" d="M56 130 120 116 184 130 170 199 120 219 70 199Z"/>
    <path fill="#f38633" d="M62 130 120 156 120 219 81 202Z"/>
    <path fill="#f9b64b" d="M78 144 120 170 162 144 148 199 120 219 92 199Z"/>
    <path fill="#ffe2a4" d="M78 144 120 170 120 219 92 199Z"/>
    <path fill="#f47929" d="m96 171 11 4 9-4-8 12Zm28 0 11 4 9-4-11 12Zm-14 18 10 3 10-3-10 11Z"/>
    <path fill="#b53b25" d="m47 126 73 14 73-14-73 46Z"/>
    <g class="owl-wing">
      <path fill="#203648" d="M51 123 26 151 18 211 48 196 79 153Z"/>
      <path fill="#39617a" d="m51 123-25 28-8 60 27-51 34-7Z"/>
      <path fill="#578798" d="m51 123-25 28 19 9 34-7Z"/>
      <path fill="#142b3a" d="m79 153-31 43-13 21 35-18Z"/>
      <path fill="#2a4d62" d="m79 153-34 7-27 51Z"/>
    </g>
    <g class="owl-wing owl-wing-right">
      <path fill="#172a39" d="m189 123 25 28 8 60-30-15 13 21-35-18-9-46Z"/>
      <path fill="#416b7b" d="m189 123 25 28 8 60-27-51-34-7Z"/>
      <path fill="#345569" d="m161 153 34 7 27 51Z"/>
      <path fill="#233e52" d="m161 153 31 43 13 21-35-18Z"/>
    </g>
    <path fill="#ffba45" d="m70 212 12-7 23 10-7 10-9-5-7 5-8-4Zm100 0-12-7-23 10 7 10 9-5 7 5 8-4Z"/>
    <path fill="#d95e21" d="m82 205 23 10-7 10Zm76 0-23 10 7 10Z"/>
  </g>
  <g class="owl-head">
    <path fill="#a33124" d="M20 21 76 42 120 24 164 42 220 21 206 65 218 100 202 136 157 157 120 168 83 157 38 136 22 100 34 65Z"/>
    <path fill="#f97332" d="m20 21 56 21 44-18 44 18 56-21-25 56-75 50-75-50Z"/>
    <path fill="#ffac47" d="m20 21 56 21 44 54-75-30Z"/>
    <path fill="#f99439" d="m76 42 44-18 44 18-44 54Z"/>
    <path fill="#e4592b" d="m120 24 44 18-44 54Z"/>
    <path fill="#c33828" d="m164 42 56-21-25 56-75 19Z"/>
    <path fill="#742c2a" d="M20 21 42 75 67 55ZM220 21 198 75 173 55Z"/>
    <path fill="#ffbc58" d="m20 21 47 34 53 41-24-34Zm200 0-47 34-53 41 24-34Z"/>
    <path fill="#e45228" d="m34 65 36-14 50 45 53-41 33 10 12 35-16 36-45 21-37 11-37-11-45-21-16-36Z"/>
    <path fill="#ff9641" d="m34 65-12 35 16 36 30-25ZM206 65l12 35-16 36-30-25Z"/>
    <path fill="#fff0c5" d="M36 86 57 60 89 58 120 90 151 58 183 60 204 86 194 122 169 140 142 144 120 162 98 144 71 140 46 122Z"/>
    <path fill="#ffd688" d="m120 90 31-32 32 2 21 26-10 36-25 18-27 4-22 18Z"/>
    <path fill="#ffebad" d="m120 90 31-32 32 2 21 26-10 36-52 22Z"/>
    <path fill="#ffc263" d="m36 86 10 36 25 18 27 4-28-17Zm168 0-10 36-25 18-27 4 28-17Z"/>
    <path fill="#ffd585" d="m98 144 22-43v61Z"/>
    <path fill="#f49f41" d="m142 144-22-43v61Z"/>
    <g class="owl-eyes">
      <g transform="translate(79 95)">${eye}</g>
      <g transform="translate(161 95)">${eye}</g>
    </g>
    <path class="owl-bill" fill="#702c23" d="m106 119 14-8 14 8-14 23Z"/>
    <path fill="#ffb12e" d="m103 115 17-13 17 13-17 16Z"/>
    <path fill="#eb5e1a" d="m120 102 17 13-17 16Z"/>
    <path fill="#fff2aa" d="m103 115 17-13-6 12Z"/>
  </g>`;
  return art;
}
