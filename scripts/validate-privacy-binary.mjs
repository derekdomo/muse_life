// Synthetic self-test for audit-privacy-binary.mjs. Sensitive shapes
// are assembled at runtime so this tracked file contains none of them.
import { extractStrings, imageMetadata, isBinary, scanBinaryStrings } from './audit-privacy-binary.mjs';

let passed = 0;
let failed = 0;
function check(label, condition) {
  if (condition) { passed++; } else { failed++; console.log(`FAIL ${label}`); }
}

const uuid = ['123e4567', 'e89b', '42d3', 'a456', '426614174000'].join('-');
const otherEmail = 'someone' + '@' + 'example' + '.com';
const commitEmail = 'committer' + '@' + 'example' + '.com';
const homePath = '/' + 'home' + '/synthetic/project/';
const privateKey = '-----BEGIN ' + 'PRIVATE KEY-----';
const binary = (text) => Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(text, 'latin1'), Buffer.from([0, 3])]);

check('binary detection uses NUL in head', isBinary(binary('plain synthetic text')) && !isBinary(Buffer.from('plain text')));
check('clean binary has no findings', scanBinaryStrings('a.png', binary('synthetic clean embedded string'), commitEmail).length === 0);

const uuidFindings = scanBinaryStrings('a.png', binary(`id ${uuid} end`), commitEmail);
check('ascii uuid detected as unreviewed', uuidFindings.length === 1 && uuidFindings[0].category === 'uuid' && uuidFindings[0].classification === 'unreviewed');
check('ascii uuid offset points at match', uuidFindings[0].offset === 4 + 3);

check('c2pa uuid classified as provenance',
  scanBinaryStrings('a.png', binary(`c2pa asset ${uuid}`), commitEmail)[0]?.classification === 'content_provenance_identifier');
check('commit email classified separately',
  scanBinaryStrings('a.png', binary(`by ${commitEmail}`), commitEmail)[0]?.classification === 'commit_identity');
check('history identity set classifies embedded author email',
  scanBinaryStrings('a.png', binary(`by ${commitEmail}`), new Set([commitEmail]))[0]?.classification === 'commit_identity');
check('other email unreviewed',
  scanBinaryStrings('a.png', binary(`by ${otherEmail}`), commitEmail)[0]?.classification === 'unreviewed');
check('home path needs owner decision',
  scanBinaryStrings('a.png', binary(`src ${homePath}`), commitEmail)[0]?.classification === 'local_absolute_path_needs_owner_decision');
check('private key is hard failure',
  scanBinaryStrings('a.png', binary(privateKey), commitEmail)[0]?.classification === 'hard_failure');

const utf16 = Buffer.concat([Buffer.from([0, 9]), Buffer.from(`by ${otherEmail}`, 'utf16le'), Buffer.from([0, 9])]);
const utf16Findings = scanBinaryStrings('a.png', utf16, commitEmail);
check('utf16le email detected', utf16Findings.length === 1 && utf16Findings[0].encoding === 'utf16le');
check('strings below minimum length ignored', extractStrings(binary('short')).length === 0);

const allFindings = [
  ...uuidFindings,
  ...scanBinaryStrings('a.png', binary(`${otherEmail} ${homePath} ${privateKey}`), commitEmail),
];
const serialized = JSON.stringify(allFindings);
check('findings record no matched values',
  ![uuid, otherEmail, homePath, privateKey].some((value) => serialized.includes(value)));

function jpegSegment(marker, payload) {
  const head = Buffer.alloc(4);
  head[0] = 0xff; head[1] = marker; head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from([1, 2, 3, 4])])),
  jpegSegment(0xfe, Buffer.from('synthetic comment')),
  jpegSegment(0xda, Buffer.alloc(0)),
]);
const jpegMeta = imageMetadata('a.jpg', jpeg);
check('jpeg exif and comment inventoried',
  jpegMeta.map((s) => s.kind).join(',') === 'jpeg_exif,jpeg_comment' && jpegMeta.every((s) => s.byteLength > 0));
check('jpeg metadata records no content', !JSON.stringify(jpegMeta).includes('synthetic comment'));

function pngChunk(type, payload) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(payload.length, 0); head.write(type, 4, 'latin1');
  return Buffer.concat([head, payload, Buffer.alloc(4)]);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  pngChunk('IHDR', Buffer.alloc(13)),
  pngChunk('tEXt', Buffer.from('synthetic')),
  pngChunk('eXIf', Buffer.from([1, 2, 3])),
  pngChunk('caBX', Buffer.from([4, 5, 6, 7])),
  pngChunk('IEND', Buffer.alloc(0)),
]);
check('png text, exif and provenance chunks inventoried',
  imageMetadata('a.png', png).map((s) => s.kind).join(',') === 'png_tEXt,png_eXIf,png_caBX');

function webpChunk(type, payload) {
  const head = Buffer.alloc(8);
  head.write(type.padEnd(4, ' '), 0, 'latin1'); head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload, Buffer.alloc(payload.length % 2)]);
}
const webpBody = Buffer.concat([Buffer.from('WEBP'), webpChunk('EXIF', Buffer.from([1, 2, 3])), webpChunk('XMP', Buffer.from('synthetic'))]);
const webpHead = Buffer.alloc(8);
webpHead.write('RIFF', 0, 'latin1'); webpHead.writeUInt32LE(webpBody.length, 4);
check('webp exif and xmp chunks inventoried',
  imageMetadata('a.webp', Buffer.concat([webpHead, webpBody])).map((s) => s.kind).join(',') === 'webp_exif,webp_xmp');
check('unknown binary has no metadata segments', imageMetadata('a.bin', binary('synthetic clean string')).length === 0);

console.log(`validate-privacy-binary: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
