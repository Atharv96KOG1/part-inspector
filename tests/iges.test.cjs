const fs=require('fs'); const occt=require('../vendor/occt-import-js.js');
occt().then(o=>{ const r=o.ReadIgesFile(new Uint8Array(fs.readFileSync(__dirname+'/../models/sample-cube-10mm.igs')),{linearUnit:'millimeter',linearDeflectionType:'absolute_value',linearDeflection:0.05,angularDeflection:0.2});
 const p=r.meshes.flatMap(m=>Array.from(m.attributes.position.array)); const mn=[0,1,2].map(k=>Math.min(...p.filter((_,i)=>i%3==k))), mx=[0,1,2].map(k=>Math.max(...p.filter((_,i)=>i%3==k)));
 console.log('IGES success',r.success,'meshes',r.meshes.length,'bbox mm',mn,mx); });
