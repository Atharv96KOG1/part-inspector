import { solve321, pivotCalibrate, apply4, mul4 } from '../align.js';
const rnd = (a=-1,b=1) => a + Math.random()*(b-a);
function randRot(){ // random rotation via quaternion
  let q=[rnd(),rnd(),rnd(),rnd()]; const n=Math.hypot(...q); q=q.map(v=>v/n); const [w,x,y,z]=q;
  return [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w), 2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w), 2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)];
}
let worst=0, worstPiv=0, rejected=0;
for (let trial=0; trial<2000; trial++){
  const R=randRot(), t=[rnd(-2,2),rnd(0,2),rnd(-2,2)];
  const G=[R[0],R[1],R[2],t[0], R[3],R[4],R[5],t[1], R[6],R[7],R[8],t[2], 0,0,0,1];
  // box part 0.2 x 0.1 x 0.05 m: A = bottom z=0, B = side y=0, C = end x=0
  const onA=()=>[rnd(0.01,0.19),rnd(0.01,0.09),0], onB=()=>[rnd(0.01,0.19),0,rnd(0.01,0.04)], onC=()=>[0,rnd(0.01,0.09),rnd(0.01,0.04)];
  const model=[onA(),onA(),onA(),onB(),onB(),onC()];
  // real points: DIFFERENT spots on the same surfaces, random pick order, then moved by G
  const realLocal=[onA(),onA(),onA(),onB(),onB(),onC()];
  if (Math.abs(model[3][0]-model[4][0])<0.02 || Math.abs(realLocal[3][0]-realLocal[4][0])<0.02) continue;
  const real=realLocal.map(p=>apply4(G,p));
  let T; try { ({T}=solve321(model, real)); } catch(e){ rejected++; continue; }
  // T must equal G: check corners
  for (const c of [[0,0,0],[0.2,0.1,0.05],[0.2,0,0],[0,0.1,0.05]]){
    const a=apply4(T,c), b=apply4(G,c); worst=Math.max(worst,Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]));
  }
}
// pivot calibration with 0.3 mm noise
const tip=[0.01,-0.02,-0.06], c=[0.3,1.0,-0.4]; const S=[];
for(let i=0;i<300;i++){ const R=randRot(); const p=[0,1,2].map(r=>c[r]-(R[r*3]*tip[0]+R[r*3+1]*tip[1]+R[r*3+2]*tip[2])+rnd(-3e-4,3e-4)); S.push({R,p}); }
const r=pivotCalibrate(S);
worstPiv=Math.hypot(...r.tip.map((v,i)=>v-tip[i]));
console.log('rejected badly spread trials:',rejected); console.log('3-2-1 max error (m):', worst.toExponential(2), worst<1e-9?'PASS':'FAIL');
console.log('pivot tip error (mm):', (worstPiv*1000).toFixed(3), 'rms(mm):', (r.rms*1000).toFixed(3), worstPiv<5e-4?'PASS':'FAIL');
// regression: tertiary point exactly ~2 mm from secondary plane on one side only
{
  const c=Math.cos,s=Math.sin,a=0.7; const G=[c(a),-s(a),0,0.2, s(a),c(a),0,0.9, 0,0,1,-0.5, 0,0,0,1];
  const m=[[-3,10,-3],[3,10,-2],[0,10,3],[-3,5,5],[3,6,5],[5,4,0]].map(p=>p.map(v=>v/1000));
  const r=[[-4,10,4],[4,10,4],[2,10,-4],[-4,2,5],[4,8,5],[5,7,3]].map(p=>apply4(G,p.map(v=>v/1000)));
  const {T}=solve321(m,r); const q=[0.005,0,-0.005]; const A=apply4(T,q),B=apply4(G,q);
  const e=Math.hypot(A[0]-B[0],A[1]-B[1],A[2]-B[2]); console.log('boundary case err (m):', e.toExponential(2), e<1e-9?'PASS':'FAIL');
}

if (!(worst<1e-9 && worstPiv<5e-4)) { console.error('align test FAILED'); process.exit(1); }
