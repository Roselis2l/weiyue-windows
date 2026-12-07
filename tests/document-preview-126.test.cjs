'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {MIME,LIMITS,decodeText,zipDirectory,isDocumentBytes,parseDocument}=require('../app/core/document-preview.cjs');
const {previewDocument}=require('../app/core/document-preview-job.cjs');
const {zip,workbookFiles,xlsx}=require('./fixtures-document-126.cjs');
const attachments=require('../app/core/attachments.cjs'),viewer=require('../app/core/attachment-viewer.cjs'),download=require('../app/core/attachment-download.cjs');
const fid='9007199254740993123';
test('xlsx yields bounded cached values and named sheets, keeps formula inert',()=>{const r=parseDocument(xlsx(),MIME.xlsx);assert.equal(r.sheets.length,2);assert.equal(r.sheets[0].rows[0].cells[0].value,'中文 & 合成');assert.equal(r.sheets[0].rows[0].cells[2].value,'123');assert.equal(r.sheets[0].rows[0].cells[3].value,'[公式无缓存值]');assert.equal(r.sheets[0].rows[0].cells[4].value,'<img src=x onerror=alert(1)>');assert.equal(r.sheets[1].rows[0].number,3);assert.equal(r.truncated,false);});
test('xlsx handles stored and deflated entries identically',()=>assert.deepEqual(parseDocument(zip(workbookFiles()),MIME.xlsx),parseDocument(xlsx(),MIME.xlsx)));
test('xlsx exact package identity excludes arbitrary ZIP and macro workbooks',()=>{assert.equal(isDocumentBytes(zip({'a.txt':'test'}),MIME.xlsx),false);const files=workbookFiles();files['[Content_Types].xml']=files['[Content_Types].xml'].replace('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml','application/vnd.ms-excel.sheet.macroEnabled.main+xml');assert.throws(()=>parseDocument(zip(files),MIME.xlsx));});
test('xlsx rejects encrypted, multidisk, invalid size, overlapping local records and traversal',()=>{for(const mutate of [b=>b.writeUInt16LE(2049,6),b=>b.writeUInt16LE(1,b.length-18),b=>b.writeUInt32LE(0xffffffff,b.length-6)]){const b=xlsx();mutate(b);assert.throws(()=>parseDocument(b,MIME.xlsx));}const files=workbookFiles();files['../evil']='no';assert.throws(()=>zipDirectory(zip(files)));});
test('xlsx CRC validates compressed content before XML parse',()=>{const b=zip(workbookFiles());b[90]^=1;assert.throws(()=>parseDocument(b,MIME.xlsx));});
test('xlsx rejects entities, DTD and unknown entity names',()=>{for(const payload of ['<!DOCTYPE x [<!ENTITY x "private">]><x>&x;</x>','<!ENTITY x SYSTEM "file:///C:/private"><x/>','<x>&unknown;</x>']){const files=workbookFiles();files['xl/workbook.xml']=payload;assert.throws(()=>parseDocument(zip(files),MIME.xlsx));}});
test('xlsx ignores external worksheet relationships, never treats arbitrary targets as local paths',()=>{const files=workbookFiles();files['xl/_rels/workbook.xml.rels']=files['xl/_rels/workbook.xml.rels'].replace('Target="worksheets/sheet1.xml"','Target="../../secret.xml"');const r=parseDocument(zip(files),MIME.xlsx);assert.equal(r.sheets.length,1);assert.equal(r.sheets[0].name,'合成表二');});
test('xlsx limits declared expanded bytes and compressible ZIP bombs before inflate',()=>{const files=workbookFiles();files['xl/worksheets/sheet1.xml']=' '.repeat(2*1024*1024);assert.throws(()=>parseDocument(zip(files,{compress:true}),MIME.xlsx),/DOCUMENT_LIMIT/);});
test('xlsx row/column/globalcell bounds and long content report truncation',()=>{const files=workbookFiles();files['xl/worksheets/sheet1.xml']='<worksheet><sheetData>'+Array.from({length:501},(_,i)=>'<row r="'+(i+1)+'"><c r="A'+(i+1)+'" t="inlineStr"><is><t>'+('字'.repeat(i===0?1001:1))+'</t></is></c><c r="BA'+(i+1)+'"><v>77</v></c></row>').join('')+'</sheetData></worksheet>';const r=parseDocument(zip(files),MIME.xlsx);assert.equal(r.sheets[0].rows.length,500);assert.equal(r.sheets[0].rows[0].cells.length,1);assert.equal(r.truncated,true);});
test('text decoding accepts UTF8/BOM UTF16LE/BE and GB18030 without replacement',()=>{for(const b of [Buffer.from('中文'),Buffer.concat([Buffer.from([239,187,191]),Buffer.from('中文')]),Buffer.concat([Buffer.from([255,254]),Buffer.from('中文','utf16le')]),Buffer.from([254,255,0x4e,0x2d,0x65,0x87]),Buffer.from([0xd6,0xd0,0xce,0xc4])])assert.equal(decodeText(b).text,'中文');assert.match(decodeText(Buffer.from([0xd6,0xd0,0xce,0xc4])).encoding,/GB18030/);});
test('text decoding rejects binary controls and oversized input',()=>{for(const b of [Buffer.from([0,1,2]),Buffer.from([255,254,0]),Buffer.alloc(LIMITS.textBytes+1)])assert.throws(()=>decodeText(b));});
test('explicit UTF8 BOM never falls back to a different encoding',()=>assert.throws(()=>decodeText(Buffer.from([239,187,191,0xd6,0xd0]))));
test('XLSX phonetic annotations never join visible shared or inline cell text',()=>{const files=workbookFiles();files['xl/sharedStrings.xml']=files['xl/sharedStrings.xml'].replace('中文 &amp; 合成</t>','中文 &amp; 合成</t><rPh sb="0" eb="2"><t>发音注释</t></rPh>');files['xl/worksheets/sheet1.xml']=files['xl/worksheets/sheet1.xml'].replace('第二行</t>','第二行</t><rPh sb="0" eb="2"><t>发音注释</t></rPh>');const r=parseDocument(zip(files),MIME.xlsx);assert.equal(r.sheets[0].rows[0].cells[0].value,'中文 & 合成');assert.equal(r.sheets[0].rows[1].cells[0].value,'第二行');});
test('Markdown retains original HTML, URLs and syntax as plain text, truncates visible text only',()=>{const text='# 标题\n<script>globalThis.bad=true</script>\n![x](https://example.invalid/x)';const r=parseDocument(Buffer.from(text),MIME.md);assert.equal(r.text,text);assert.equal(r.truncated,false);assert.equal(parseDocument(Buffer.from('x'.repeat(LIMITS.textChars+1)),MIME.md).truncated,true);});
test('CSV parses quoted commas, embedded newlines, escaped quotes and formula as text',()=>{const r=parseDocument(Buffer.from('姓名,备注\r\n合成,"一,二\n三"\r\n"引号""","=HYPERLINK(""https://example.invalid"")"'),MIME.csv);assert.equal(r.sheets[0].rows[1].cells[1].value,'一,二\n三');assert.equal(r.sheets[0].rows[2].cells[0].value,'引号"');assert.equal(r.sheets[0].rows[2].cells[1].value,'=HYPERLINK("https://example.invalid")');});
test('CSV malformed quotes rejected and exact boundary preserves earlier truncation notice',()=>{assert.throws(()=>parseDocument(Buffer.from('a,"unfinished'),MIME.csv));assert.throws(()=>parseDocument(Buffer.from('"a"bad'),MIME.csv));const text='x'.repeat(1001)+'\n'+'a\n'.repeat(499);const r=parseDocument(Buffer.from(text),MIME.csv);assert.equal(r.rows,500);assert.equal(r.truncated,true);});
test('CSV bounds rows/columns/cells and Markdown permits empty files',()=>{const r=parseDocument(Buffer.from(('a,'.repeat(51)+'b\n').repeat(501)),MIME.csv);assert(r.cells<=LIMITS.cells);assert(r.rows<=LIMITS.rows);assert.equal(r.truncated,true);assert.equal(parseDocument(Buffer.alloc(0),MIME.md).text,'');});
test('document metadata requires exact FID and supported extension, conservative size bounds',()=>{for(const ext of ['xlsx','md','csv']){const r=attachments.normalizeAttachmentMetadata({kind:'file',fid,state:'needs-metadata'},{fid,extension:ext,filename:'合成.'+ext,filesize:100});assert.equal(r.kind,'document');assert.equal(r.mime,MIME[ext]);assert.deepEqual(attachments.normalizeAttachments({attachments:[r]}),[r]);}assert.throws(()=>attachments.normalizeAttachmentMetadata({kind:'file',fid,state:'needs-metadata'},{fid,extension:'xlsx',filesize:LIMITS.xlsxBytes+1}));assert.throws(()=>attachments.normalizeAttachmentMetadata({kind:'video',fid,state:'needs-metadata'},{fid,extension:'csv'}));});
test('document transport, viewer and download agree, preserve original bytes and safe extension',async()=>{for(const[ext,bytes]of[['xlsx',xlsx()],['md',Buffer.from('# hello')],['csv',Buffer.from('a,b\n1,2')]]){const mime=MIME[ext],attachment={kind:'document',fid,state:'ready',mime,name:'合成.'+ext,url:attachments.sourceUrl(fid)},value=await attachments.fetchAttachment({attachment,fetch:async()=>new Response(bytes,{headers:{'content-type':'application/octet-stream'}})});assert.deepEqual(value.bytes,bytes);assert.equal(viewer.validateAttachment(value).kind,'document');assert.equal(download.validateDownload(value).kind,'document');assert.equal(download.safeDownloadName('bad.exe',mime),'bad.'+ext);}});
test('document transport rejects misleading response MIME or binary body without disclosing bytes',async()=>{const attachment={kind:'document',fid,state:'ready',mime:MIME.csv,name:'x.csv',url:attachments.sourceUrl(fid)};for(const[bytes,mime]of[[Buffer.from('a,b'),'text/html'],[Buffer.from([0,0,0]),'text/csv']])await assert.rejects(attachments.fetchAttachment({attachment,fetch:async()=>new Response(bytes,{headers:{'content-type':mime}})}),{code:'ATTACHMENT_TYPE'});});
test('worker parse resolves bounded preview and respects abort and timeout',async()=>{assert.equal((await previewDocument({mime:MIME.xlsx,bytes:xlsx()})).format,'xlsx');const c=new AbortController();c.abort();await assert.rejects(previewDocument({mime:MIME.md,bytes:Buffer.from('x')},{signal:c.signal}),/DOCUMENT_ABORT/);await assert.rejects(previewDocument({mime:MIME.xlsx,bytes:xlsx()},{timeoutMs:1}),/DOCUMENT_TIMEOUT/);});

test('TXT shares bounded safe parsing and renders literals as text',async()=>{
 const content='中文逐字稿\n<script>literal only</script>\nhttps://example.invalid/';
 for(const bytes of [Buffer.from(content),Buffer.concat([Buffer.from([255,254]),Buffer.from(content,'utf16le')])]){
  const result=await previewDocument({mime:MIME.txt,bytes});
  assert.equal(result.format,'txt');assert.equal(result.text,content);
  assert.equal(result.truncated,false);
 }
 assert.equal(parseDocument(Buffer.alloc(0),MIME.txt).text,'');
 assert.equal(parseDocument(Buffer.from('x'.repeat(LIMITS.textChars+1)),MIME.txt).truncated,true);
 for(const bad of [Buffer.alloc(LIMITS.textBytes+1),Buffer.from([0,0]),Buffer.from('MZ executable'),Buffer.from('%PDF-1.7')])
  assert.equal(isDocumentBytes(bad,MIME.txt),false);
 const renderer=require('node:fs').readFileSync(require('node:path').join(__dirname,'../app/renderer/attachment-viewer.js'),'utf8');
 assert.match(renderer,/\['md','docx','txt'\]\.includes\(preview\.format\)/);
 assert.match(renderer,/\$\('text-preview'\)\.textContent=preview\.text/);
});
test('resolved TXT can preview and save original, rejecting unrelated MIME and declared oversize',async()=>{
 const pending={kind:'file',fid,state:'needs-metadata'};
 const attachment=attachments.normalizeAttachmentMetadata(pending,{fid,extension:'TXT',filename:'节录.TXT',filesize:9});
 assert.equal(attachment.mime,MIME.txt);assert.equal(attachment.kind,'document');
 const bytes=Buffer.from('中文\nx');
 for(const type of ['text/plain; charset=utf-8','application/octet-stream']){
  const value=await attachments.fetchAttachment({attachment,fetch:async()=>new Response(bytes,{headers:{'content-type':type}})});
  assert.deepEqual(value.bytes,bytes);assert.deepEqual(download.validateDownload(value).bytes,bytes);
  assert.equal(viewer.validateAttachment(value).kind,'document');
 }
 await assert.rejects(attachments.fetchAttachment({attachment,fetch:async()=>new Response(bytes,{headers:{'content-type':'text/html'}})}),{code:'ATTACHMENT_TYPE'});
 assert.throws(()=>attachments.normalizeAttachmentMetadata(pending,{fid,extension:'txt',filesize:LIMITS.textBytes+1}),{code:'ATTACHMENT_TOO_LARGE'});
 assert.equal(download.safeDownloadName('raw.exe',MIME.txt),'raw.txt');
});
