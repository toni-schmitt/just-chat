import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

// Sample only images inside this test answer. Use the same Chromium decoder,
// output size and color space for the source, old PNG and projected image.
function sampleGuide(side) {
  const root = side==='local' ? document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot :
    side==='embedded' ? (document.documentElement.hasAttribute('data-jc-frame') && document.body) :
    document.querySelector('[data-just-chat-result=inline]');
  if (!root) return [];
  const regions=[root], images=[];
  for(const region of regions) {
    for(const frame of region.querySelectorAll('iframe')) if(frame.contentDocument?.body) regions.push(frame.contentDocument.body);
    for(const img of region.querySelectorAll('img')) {
      const rect=img.getBoundingClientRect();
      if (!img.complete || !img.naturalWidth || rect.width<100 || rect.height<100) continue;
      const width=Math.round(rect.width*devicePixelRatio), height=Math.round(rect.height*devicePixelRatio);
      if(width*height>6000000) continue;
      function paint(source,w,h) {
        const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
        canvas.getContext('2d').drawImage(source,0,0,w,h); return canvas;
      }
      const scale=Math.min(1,960/Math.max(img.naturalWidth,img.naturalHeight));
      const old=side==='local'?null:paint(img,Math.max(1,Math.round(img.naturalWidth*scale)),Math.max(1,Math.round(img.naturalHeight*scale)));
      images.push({width,height,dpr:devicePixelRatio,cssWidth:rect.width,cssHeight:rect.height,
        natural:[img.naturalWidth,img.naturalHeight],alt:img.alt,mime:img.currentSrc.match(/^data:([^;,]+)/)?.[1],
        png:paint(img,width,height).toDataURL(),old:old && paint(old,width,height).toDataURL()});
    }
  }
  return images;
}

async function locateGraphic(side) {
  const host=document.querySelector(side==='source'?'[data-just-chat-result=inline]':'.inline-result[data-live]');
  if(!host) return {graphics:[]};
  const root=host.querySelector('.widget-content')?.shadowRoot || host;
  const graphics=[...root.querySelectorAll('img,svg,[role=img],canvas,iframe,[data-embedded-widget]')].filter(el=>{
    const rect=el.getBoundingClientRect();
    return rect.width>=90 && rect.height>=90;
  });
  const node=graphics[0] || root.firstElementChild;
  if(!node) return {graphics:[]};
  if(side==='local') {
    node.scrollIntoView({block:'start'});
    await new Promise(resolve=>setTimeout(resolve,300));
  }
  const rect=node.getBoundingClientRect();
  const x=Math.max(0,Math.ceil(rect.x)), y=Math.max(0,Math.ceil(rect.y));
  const scroller=side==='local' && host.closest('.chat-scroll')?.getBoundingClientRect();
  const width=Math.min(1100,Math.floor(Math.min(innerWidth,rect.right))-x);
  const height=Math.min(850,Math.floor(Math.min(scroller?.bottom||innerHeight,rect.bottom))-y);
  return {dpr:devicePixelRatio,rect:width>0 && height>0?{x,y,width,height}:null,
    graphics:graphics.map(el=>{
      const box=el.getBoundingClientRect();
      return {tag:el.localName,display:[box.width,box.height],natural:[el.naturalWidth||0,el.naturalHeight||0],
        alt:el.getAttribute('alt'),mediaType:el.currentSrc?.match(/^data:([^;,]+)/)?.[1],viewBox:el.getAttribute('viewBox')};
    })};
}

export async function captureGuideImages(guest,shell,output) {
  await mkdir(output,{recursive:true});
  const result={};
  // Save the presented pixels first. Reading an image through a canvas is
  // optional: Chromium can display images that disallow canvas readback.
  for(const [wc,side] of [[guest,'source'],[shell,'local']]) {
    const info=await wc.executeJavaScript('('+locateGraphic.toString()+')('+JSON.stringify(side)+')').catch(error=>({error:error.message}));
    const shot=await wc.capturePage(info.rect||{x:0,y:0,width:640,height:640}).catch(()=>null);
    if(shot && !shot.isEmpty()) await writeFile(path.join(output,side+'-paint.png'),shot.toPNG());
    result[side]={...info,captured:!!shot && !shot.isEmpty()};
    await writeFile(path.join(output,'sizes.json'),JSON.stringify(result,null,2));
  }
  for(const [wc,side] of [[guest,'source'],[shell,'local']]) {
    const script='('+sampleGuide.toString()+')';
    const sample=async (doc,region)=>doc.executeJavaScript('(()=>{try{return {images:'+script+'('+JSON.stringify(region)+')}}catch(e){return {error:String(e)}}})()');
    try {
      const items=await sample(wc,side);
      if(items.error) throw Error(items.error);
      if(side==='source') for(const frame of wc.mainFrame.framesInSubtree) {
        if(frame===wc.mainFrame || !await frame.executeJavaScript("document.documentElement?.hasAttribute('data-jc-frame')").catch(()=>false)) continue;
        const sub=await sample(frame,'embedded');
        if(sub.images) items.images.push(...sub.images);
      }
      result[side].images=[];
      for(const [i,{png,old,...meta}] of items.images.entries()) {
        result[side].images.push(meta);
        const save=(name,data)=>writeFile(path.join(output,name+'-'+i+'.png'),Buffer.from(data.split(',')[1],'base64'));
        await save(side,png);
        if(old) await save('previous',old);
      }
    } catch(error) {result[side].samplingError=error.message;}
  }
  await writeFile(path.join(output,'sizes.json'),JSON.stringify(result,null,2));
  console.log('Guide image evidence:',JSON.stringify(result));
  if(!result.source.captured || !result.local.captured) throw new Error('Missing painted comparison.');
  return result;
}
