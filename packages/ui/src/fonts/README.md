# Anek

`anek.woff2` (weights 400 to 700), `anek-accents.woff2` (the same, é and its like) and `anek-narrow.woff2` (78% wide, bold) are cut from Anek Latin 2021 by
Ek Type, <https://github.com/EkType/Anek>, under the SIL Open Font License in `OFL.txt`. They hold Latin
letters, figures, ₹ and our punctuation, and nothing else. Names in other scripts use the device's own font.

To cut them again, with `fonttools` and `brotli` from a file with both axes: pin `wdth` to 100 and limit `wght`
to 400:700, or pin 78 and 700; keep U+0020-007E, U+00A0, `©°·₹–—‘’“”•…−×÷` (for the accents the rest of U+00A1-00FF), and the features
`kern`, `tnum`, `mark` and `ccmp`.
