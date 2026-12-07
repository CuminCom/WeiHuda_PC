/** Original decorative landscape; no network, fonts or image assets required. */
export function Landscape() {
  return <svg className="wh-landscape" viewBox="0 0 540 240" preserveAspectRatio="xMaxYMax meet" fill="none" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="wh-haze" gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="130" y2="0"><stop stopColor="white" stopOpacity="0"/><stop offset="1" stopColor="white"/></linearGradient>
      <mask id="wh-edge"><rect width="540" height="240" fill="url(#wh-haze)"/></mask>
      <pattern id="wh-etch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(29)"><path d="M0 0v5" stroke="#e5eddb" opacity=".32" strokeWidth="1.4"/></pattern>
      <g id="wh-pine"><path d="M0 0-5 9h3l-6 8h4l-7 9h9v7h4v-7h9l-7-9h4l-6-8h3Z" fill="currentColor"/></g>
    </defs>
    <g mask="url(#wh-edge)">
    <circle cx="390" cy="59" r="29" fill="#d9ad7e" opacity=".85"/>
    <g stroke="#819283" strokeWidth="1.25" strokeLinecap="round"><path d="M237 39q6-2 11 4 4-6 10-6m11 10q5-2 8 2 3-4 8-4m-68 5q3-1 6 2 2-3 6-3"/></g>
    <path d="M0 220Q19 204 43 181c44-12 55-32 84-41s53-54 74-56c14-1 24 19 39 15 19-4 40-40 56-43 18-3 57 56 93 62s51-30 70-26 60 41 81 39v109H0Z" fill="#cfd9c8"/>
    <path d="M0 237Q24 213 53 199c46-9 60-36 93-42s55-27 79-47c15-12 28-2 42 4 26 11 46-13 68-22 20-8 49 24 72 23 43-2 76-51 102-50 13 0 22 9 31 16v159H0Z" fill="#aebfac"/>
    <path d="M90 204c30-8 51-18 77-37s45-19 71-25c36-9 71-43 97-50 20-8 49 24 72 23 43-2 76-51 102-50 13 0 22 9 31 16v159H90Z" fill="url(#wh-etch)"/>
    <path d="M131 199c23-7 45-28 69-30 39-2 72-37 98-40 34-4 55 17 75 13s43-36 62-34c21 2 48 36 68 35 17-1 24-9 37-6v103H131Z" fill="#809f8d"/>
    <path d="M0 231c54-5 87-33 126-37 18-2 32 2 49-1 37-7 72-28 100-26 48 3 59 20 113-7 52-26 97 0 152-26v106H0Z" fill="#5b8173"/>
    <g color="#4a7263"><use href="#wh-pine" transform="translate(257 149) scale(.5)"/><use href="#wh-pine" transform="translate(269 144) scale(.62)"/><use href="#wh-pine" transform="translate(282 153) scale(.43)"/><use href="#wh-pine" transform="translate(465 131) scale(.78)"/><use href="#wh-pine" transform="translate(479 123) scale(1.05)"/><use href="#wh-pine" transform="translate(491 137) scale(.67)"/></g>
    <g transform="translate(342 76)">
      <path d="M1 92h85v3H1zM8 88h71v4H8z" fill="#e2d5b6"/>
      <path d="M14 61h5v27h-5zm53 0h5v27h-5zM30 59h4v29h-4zm22 0h4v29h-4z" fill="#865845"/>
      <path d="M16 79h53v2H16zm0 6h53v2H16z" fill="#a07a57"/>
      <path d="M16 80h2v7h-2zm7 0h2v7h-2zm38 0h2v7h-2z" fill="#926c51"/>
      <path d="M24 37h39v16H24z" fill="#b59266"/><path d="M28 37h3v16h-3zm27 0h3v16h-3z" fill="#805947"/>
      <path d="M43 28c10 12 22 24 43 23-5 6-14 11-27 11H25C12 62 4 58 0 52c16 2 32-11 43-24Z" fill="#345b50"/><path d="M1 52c23 7 60 7 85-1M11 59c23 3 44 3 66-1" stroke="#c1b590" strokeWidth="1.5"/>
      <path d="M43 6c7 12 17 23 33 23-6 5-11 8-20 8H30c-10 0-15-3-20-8 13 1 25-11 33-23Z" fill="#30564b"/><path d="M10 29c16 4 50 4 66 0m-33-16c-4 7-8 12-13 16m13-16c2 6 7 11 12 16" stroke="#a5ae8d" strokeWidth="1.5"/><path d="M43 1v7" stroke="#34564b" strokeWidth="2.5"/>
    </g>
    <path d="M54 240c58-16 79-29 113-26 49 5 89 9 138-18 37-21 56-30 93-29 61 2 105 13 142-8v81Z" fill="#365f53"/>
    <path d="M286 240c20-11 68-13 75-24 8-11-40-8-35-18 3-8 26-11 40-17 8-3 5-8-1-11 8 1 16 6 9 11-9 6-34 11-34 16 0 5 48 6 41 18-4 9-28 14-45 25Z" fill="#b5b79a"/>
    <g color="#294f43"><use href="#wh-pine" transform="translate(440 154) scale(.96)"/><use href="#wh-pine" transform="translate(455 143) scale(1.38)"/><use href="#wh-pine" transform="translate(477 154) scale(.95)"/><use href="#wh-pine" transform="translate(511 140) scale(1.48)"/><use href="#wh-pine" transform="translate(531 151) scale(1.25)"/></g>
    <g stroke="#b6c4a8" opacity=".45" strokeLinecap="round"><path d="M157 224c21-3 33 0 51 1m-45 3c15-1 22 0 31 1m68-34 17-6m156 21c24 6 46 3 65-1m-52 8c14 2 29 1 38-1"/></g>
    </g>
  </svg>;
}

