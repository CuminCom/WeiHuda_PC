import fs from 'node:fs';
const source=process.argv[2]||'artifacts/course-enrollment-observer/湖大选课助手_分享包/湖大选课助手_通用版.html';
const html=fs.readFileSync(source,'utf8');
const line=html.split(/\r?\n/).find(line=>line.startsWith('const builtIn='));
if(!line)throw new Error('Missing course catalog');
const {term,raw}=JSON.parse(line.slice('const builtIn='.length).trim().replace(/;$/,''));
const sections=raw.filter(row=>/^[\p{L}\p{N}]+-\d+$/u.test(row[0])).map(row=>({
  id:row[0],code:row[1],name:row[2],teacher:row[4],credits:row[7],
  meet:row[9].map(([day,periods,weeks])=>({day,periods,weeks}))
}));
if(sections.length<100 || new Set(sections.map(s=>s.id)).size!==sections.length)throw new Error('Unexpected catalog');
fs.writeFileSync('enrollment-preview/courses.json',JSON.stringify({term,sections})+'\n');
console.log(term,sections.length);
