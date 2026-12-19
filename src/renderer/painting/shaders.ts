export const VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 root;
layout(location=1) in vec4 shape;
layout(location=2) in vec4 info;
layout(location=3) in vec4 paint;
uniform sampler2D breeze;
uniform float time;
out vec2 uv;
out vec2 coord;
out vec4 light;
flat out int kind;
flat out vec4 details;
flat out vec4 anchor;
const vec2 size=vec2(1536.,1024.);
const float PI=3.14159265;
vec2 norm(float a){return vec2(cos(a),sin(a));}
vec2 dir(float a){return vec2(sin(a),-cos(a));}
// Integrate a tangent along a circular arc in the inclined plane of the culm.
// Bending costs height. There is no independent x offset or translation of a patch.
vec2 project(float f,float bend,float depth){
 float arc=.5*(shape.z+bend)*f;
 float a=root.w-.5*shape.z+arc;
 float s=1.-arc*arc*(.16666667-arc*arc*.00833333);
 float l=root.z*f*s;
 vec3 p=l*vec3(dir(a)*cos(depth),sin(depth));
 float scale=1./(1.-p.z*.00052);
 return vec2(p.x,p.y+.31*p.z)*scale;
}
void main(){
 kind=int(shape.x+.1);details=paint;anchor=info;
 float row=float(gl_VertexID/2)*.25;
 float side=float(gl_VertexID%2)*2.-1.;
 float seed=info.x,depth=shape.w;
 vec2 windAt=root.xy+vec2(.31*root.z*sin(root.w),-.44*root.z);
 vec2 grid=(windAt-vec2(-90.,476.))/vec2(1716.,690.);
 vec2 cells=vec2(textureSize(breeze,0));
 vec4 flow=texture(breeze,(grid*(cells-1.)+.5)/cells);
 float phase=seed*31.4+time*(3.25+seed*2.7);
 float wave=sin(phase)+.47*sin(phase*1.52);
 float raw=flow.x+flow.z*(.042-seed*.066)+wave*(.018+abs(flow.x)*.049);
 float bend=info.y*raw*1.02;
 bend=1.48*bend/sqrt(2.19+bend*bend);
 float zturn=(flow.y*.47+wave*.019)*info.y;
 float roll=flow.y*.09+.49*bend+.010*wave;
 vec2 p;
 float illum=1.+.097*flow.x+.104*flow.y+.034*flow.z+.051*flow.w;
 float width=shape.y;
 uv=paint.xy;
 coord=vec2(side,row);
 light=vec4(illum,seed,0.,0.);
 if(kind==9){
  p=vec2(188.*(side+1.),600.+156.*row);
  uv=p;
 }else if(kind<=2){
  float t=row;
  float angle=root.w-shape.z*.5+(shape.z+bend)*t;
  float sideWidth=width;
  if(kind<=1){
   float curl=depth*4.+.55*bend+seed*5.8+t*1.63;
   float flatness=.76+.24*cos(curl);
   float taper=kind==1?1.06-pow(t,1.9):1.23-.94*pow(t,2.4);
   sideWidth*=flatness*taper;
   light.z=info.z*(.77+.28*t+.078*sin(curl)+.038*side+min(.19,flow.x*.1)*t);
   light.w=clamp((root.y-718.)*.003,0.,1.);
  }else{
   sideWidth*=1.-.44*t;
   light.z=t;
  }
  p=root.xy+project(t,bend,depth+.5*t*zturn)+norm(angle)*side*sideWidth;
  uv=root.xy+project(t,0.,depth)+norm(angle-bend*t)*side*sideWidth;
 }else if(kind==3||kind>=7){
  float at=info.z,orient=info.w;
  float angle=root.w-shape.z*.5+(shape.z+bend)*at;
  vec2 node=root.xy+project(at,bend,depth+.5*at*zturn);
  float length=kind==3?paint.z*root.z:paint.z;

  float a=angle+orient+(.35*orient+.2*bend)*row;
  if(kind==8)a=angle+orient*(.18+.64*row)+.063*row+flow.z*.018;
  float widthAt=width*(.13+.92*sin(row*PI));
  if(kind==8)widthAt*=1.17-.39*row;
  p=node+dir(a)*length*row+norm(a)*side*widthAt;
  light.z=at;light.w=orient;
 }else{
  // Flower cups are separate articulated geometry on the distal joint.
  // Change yaw, foreshortening and pitch as the stem flexes.
  vec2 core=root.xy+project(1.,bend,depth+.5*zturn);
  float yaw=.39*bend+.26*flow.y+.04*wave;
  float angle=roll*(kind==6?.93:.61);
  if(kind==6)angle+=.45*(seed-.5)-.26;
  vec2 q=vec2(side,2.*row-1.);
  coord=q;
  vec2 v=q*info.zw;
  uv=paint.xy+v;
  float back=(1.-q.y*q.y)*.14;
  v.x=v.x*cos(yaw)+sin(yaw)*info.z*back;
  v.y*=1.+.145*zturn-.04*bend;
  p=core+norm(angle)*v.x-dir(angle)*v.y;
  light.z=flow.y;
 }
 gl_Position=vec4(p.x/768.-1.,(1024.-p.y)/257.-1.,0.,1.);
 uv/=size;
}`;
export const FS = `#version 300 es
precision highp float;
in vec2 uv;
in vec2 coord;
in vec4 light;
flat in int kind;
flat in vec4 details;
flat in vec4 anchor;
uniform sampler2D dawn;
uniform sampler2D evening;
uniform float dusk;
out vec4 pixel;
vec3 palette(vec3 a,vec3 b){return mix(a,b,dusk)/255.;}
// The shore is cool green and blue. Warm oat pigments are only used by the
// panicles. Continue the nearby shoreline behind the six taller seed heads.
float gold(vec2 p){
 vec3 d=textureLod(dawn,p,0.).rgb;
 return smoothstep(-.003,.067,d.r-d.g)*smoothstep(.06,.145,d.r-d.b)*smoothstep(.41,.69,d.r);
}
vec3 bank(vec2 p){return mix(textureLod(dawn,p,0.).rgb,textureLod(evening,p,0.).rgb,dusk);}
void main(){
 float edge=1.-smoothstep(.65,1.02,abs(coord.x));
 float s=light.y;
 vec3 c=vec3(0.);
 float opacity=.99;
 float flash=light.x;
 if(kind==9){
  vec2 scale=vec2(1./1536.,1./1024.);
  vec2 pos=uv/scale;
  vec3 water=bank(uv);float reed=gold(uv);
  float limit=min(696.+pos.x*.17,742.);
  if(reed>.02 && pos.y<limit){
   vec3 near=vec3(0.);
   float sum=0.;
   for(int i=1;i<=8;i++){
    float u=float(i)*2.07;
    vec2 delta=vec2(u*1.25,u*.67)*scale;
    vec2 a=uv-delta,b=uv+delta;
    float left=(1.-gold(a))/u,right=(1.-gold(b))/u;
    near+=bank(a)*left+bank(b)*right;sum+=left+right;
   }
   vec3 color=near/max(.0001,sum);
   color=mix(bank(uv-vec2(0.,24.*scale.y)),color,smoothstep(.04,.27,sum));
   water=mix(water,color,reed*(1.-smoothstep(limit-4.,limit,pos.y)));
  }
  pixel=vec4(water,1.);return;
 }else if(kind==0||kind==1){
  // Use the two paintings as color studies for each ribbon at rest. Avoid sampling
  // a fixed flower on the foliage behind its moving stem.
  vec3 day=textureLod(dawn,uv,0.).rgb;
  vec3 dark=textureLod(evening,uv,0.).rgb;
  vec3 paint=mix(day,dark,dusk);
  float warm=day.r-day.g;
  float blossom=max(smoothstep(.103,.203,warm),smoothstep(.08,.15,day.b-day.g));
  blossom=max(blossom,smoothstep(.6,.81,day.b)*smoothstep(.71,.93,day.g));
  vec3 green=palette(vec3(128.,130.,70.),vec3(50.,63.,61.));
  vec3 shadow=palette(vec3(62.,79.,39.),vec3(23.,37.,36.));
  vec3 sun=palette(vec3(224.,198.,121.),vec3(81.,83.,86.));
  vec3 plant=mix(green,shadow,light.w*.86);
  vec3 local=textureLod(dawn,details.xy/vec2(1536.,1024.),2.3).rgb;
  float strength=clamp((local.g-.18)*1.5,0.,1.);
  vec3 stalk=mix(shadow,sun,strength);
  c=mix(paint,mix(plant,stalk,.3),blossom*.98);
  c=mix(c,stalk,kind==0?.19:.25);
  float fore=light.w*smoothstep(.061,.48,abs(uv.x-.5));
  float shade=1.-.185*fore-.085*light.w;
  float patches=.032*sin(uv.x*98.+uv.y*53.)+.057*cos(uv.x*36.-uv.y*61.);
  c*=shade+patches*(.43+.75*light.w);
  c=mix(c,shadow,.15*fore);
  flash=1.+(flash-1.)*.89;
  float rim=.98+.086*(1.-abs(coord.x))+.055*coord.x;
  c*=rim*light.z;
  if(kind==1){
   c=mix(c,sun,.136*coord.y);
   c+=vec3(.11,.093,.058)*smoothstep(.75,.99,s)*coord.y*coord.y*(1.-.64*dusk);
  }
  opacity=(kind==0?.995:.96)*(.6+.4*edge);
 }else if(kind==2||kind==3){
  vec3 green=palette(vec3(85.,94.,45.),vec3(28.,38.,36.));
  vec3 gold=palette(vec3(189.,168.,86.),vec3(85.,86.,83.));
  c=mix(green,gold,(kind==2?.54:.38)*s+.18*step(.15,coord.x));
  if(kind==2&&details.w>7.5)c=mix(c,palette(vec3(242.,216.,164.),vec3(177.,145.,122.)),.36+.44*coord.y);
  c*=.8+.22*light.z+.13*coord.x;
  opacity=(kind==3?.76:.84)*(.65+.35*edge);
 }else if(kind==4||kind==5){
  vec3 day=texture(dawn,uv).rgb;
  vec3 dark=texture(evening,uv).rgb;
  vec2 q=coord;
  float d=length(q);
  float mask;
  if(kind==4){
   mask=smoothstep(.055,.175,day.r-day.g)*smoothstep(.18,.48,day.r);
   mask=max(mask,1.-smoothstep(.40,.60,length(q-vec2(0.,.07))));
  }else{
   float white=smoothstep(.21,.47,day.b)*smoothstep(.31,.60,day.g)*smoothstep(-.02,.08,day.r-day.b);
   float centre=1.-smoothstep(.28,.42,d);
   mask=max(white,centre);
  }
  opacity=mask*(1.-smoothstep(.92,1.06,d));
  if(opacity<.055)discard;
  c=mix(day,dark,dusk);
  flash=1.+(flash-1.)*.39;
 }else if(kind==6){
  float r=length(coord);
  opacity=1.-smoothstep(.52,1.1,r);
  c=palette(vec3(255.,245.,210.),vec3(185.,183.,181.));
  if(details.z==1.)c=palette(vec3(255.,194.,50.),vec3(183.,133.,61.));
  if(details.z==2.)c=palette(vec3(239.,102.,57.),vec3(147.,66.,64.));
  c*=details.w*(.97-.11*coord.y);
 }else if(kind==7){
  c=mix(palette(vec3(97.,80.,128.),vec3(54.,56.,92.)),palette(vec3(224.,200.,223.),vec3(146.,139.,181.)),details.w*.75);
  c*=.75+.46*coord.y+.19*coord.x;
  opacity=.98*(.7+.3*edge);
 }else{
  c=mix(palette(vec3(178.,137.,74.),vec3(121.,94.,86.)),palette(vec3(255.,241.,199.),vec3(218.,186.,163.)),.22+.44*details.w+.34*coord.y);
  opacity=(.875-.13*dusk)*(.55+.45*edge);c*=1.-.16*dusk;flash=1.+(flash-1.)*.53;
 }
 pixel=vec4(c*flash,opacity);
}`;
