// A one-page PDF made by hand, so no binary file sits in the repository.
module.exports = function pdf() {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 320 180]/Contents 4 0 R>>', '<</Length 27>>stream\n1 0 0 rg 0 0 320 180 re f  \nendstream'];
  let s = '%PDF-1.4\n'; const at = [];
  objs.forEach((o, i) => { at.push(s.length); s += (i + 1) + ' 0 obj' + o + 'endobj\n'; });
  const x = s.length;
  return s + 'xref\n0 5\n0000000000 65535 f \n' + at.map(a => String(a).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer<</Size 5/Root 1 0 R>>\nstartxref\n' + x + '\n%%EOF';
};
