// electron-builder writes the PDF file association of the Store package from build.fileAssociations, without a logo: add the PDF one.
const fs = require('node:fs');

module.exports = async function appxManifestCreated(file) {
  const xml = fs.readFileSync(file, 'utf8');
  const out = xml.replace(/(<uap:FileTypeAssociation Name="pdf">\s*)(?=<uap:SupportedFileTypes>)/, '$1<uap:Logo>assets\\FilePdf.png</uap:Logo>\n              ');
  if (out === xml) console.warn('appx manifest: PDF file association not found, it keeps the app logo');
  else fs.writeFileSync(file, out);
};
