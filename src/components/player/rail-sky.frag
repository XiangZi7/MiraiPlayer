// 按屏幕高度计算海平线和太阳半径，宽高比只影响视野范围。
varying vec2 vUv;
uniform float aspect;
uniform float seed;
uniform float travel;
uniform float seconds;
uniform vec3 tint;
uniform sampler2D field;

// 平滑噪声的不同频段分别表现云团、山脊和波纹。
float mist(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return texture2D(field, (cell + f + 0.5) / 256.0).r;
}

// 每层使用不同偏移和缩放，避免云边与山脊同相重叠。
float coast(vec2 p) {
  float n = 0.0;
  float weight = .51;
  for(int i=0;i<5;i++){
    n += mist(p) * weight;
    p = p * 2.14 + vec2(13.12,19.37);
    weight *= .49;
  }
  return n;
}

// 从右侧落日向左过渡到蓝调暮色。云层朝向地平线的一侧透出暖光。
vec3 sky(vec2 p, float sun, float altitude) {
  float t = max(0.0,p.y);
  float dusk = 1.0 - smoothstep(.0,.85,abs(p.x));
  float g = exp(-4.6*t);
  vec3 night = vec3(.028,.061,.138) + tint*.036;
  vec3 col = mix(night,vec3(.14,.32,.54) + tint*.072, g*1.46);
  col += vec3(.23,.024,.14)*exp(-6.0*abs(t-.115))*(.4+.6*dusk);
  col = mix(col,vec3(.98,.428,.345),(.46+.54*dusk)*exp(-12.*t));
  col += vec3(.58,.24,.085) * exp(-5.7*length(p*vec2(.54,1.54)));

  vec2 q = vec2(p.x*3.+seed+seconds*.009,p.y*9.3+seed*.31);
  float banks = coast(q);
  float wisps = mist(q*vec2(4.,20.))*.068 + mist(q*vec2(10.,49.))*.035;
  float bank = banks+wisps+.1*dusk-.36*t;
  vec3 shade = mix(vec3(.045,.09,.215),vec3(.61,.305,.405),dusk*g);
  vec3 edge = mix(vec3(.68,.35,.49), vec3(1.,.64,.4),dusk);
  float rim = smoothstep(.53,.61,bank)*(1.-smoothstep(.59,.67,bank));
  col = mix(col,shade,.74*smoothstep(.54,.69,bank));
  col += edge*(.124+.4*g)*rim;
  float flare = exp(-7.*sun);
  col += vec3(.42,.32,.105)*flare + vec3(.27,.26,.12)*exp(-19.*sun);
  col = mix(col,vec3(1.,.96,.754),1.-smoothstep(.055,.057,sun));
  float veil = mist(q*vec2(2.,28.))*.35+mist(q*vec2(.85,9.))*.65;
  col = mix(col,vec3(.94,.46,.33),.5*smoothstep(.62,.85,veil)*(1.-smoothstep(.0,.12,t)));

  // 星点只出现在云层上方，歌曲改变它们的位置。
  vec2 stars = p*74.+seed;
  float magnitude = mist(floor(stars)+37.);
  float star = 1.-smoothstep(.0,.095,length(fract(stars)-.5));
  col += vec3(.79,.9,1.)*star*smoothstep(.927,.999,magnitude)*smoothstep(.18,.48,t);

  for(int i=0;i<3;i++) {
    float layer=float(i);
    float x=p.x*(4.+layer*2.2)+seed+layer*10.;
    float valley = smoothstep(.0,.4,abs(p.x+layer*.09));
    float height = coast(vec2(x,seed+layer))*(.088+valley*.125) + .007*mist(vec2(63.*x,seed));
    height *= (1.-.24*layer)*(.25+.75*valley);
    height += max(0.,-p.x-.48)*.07;
    vec3 ridge = mix(vec3(.32,.27,.46),vec3(.048,.12,.215),layer*.49);
    ridge += vec3(.52,.21,.09)*exp(-4.1*abs(p.x))*(1.-.22*layer);
    col = mix(col,ridge,1.-smoothstep(height-.001,height+.001,p.y));
    if(i==2) {
      float light = mist(vec2(floor(x*18.),floor(t*420.)));
      col += vec3(1.,.66,.24)*smoothstep(.91,.999,light)*(1.-smoothstep(.003,.013,t))*valley;
    }
  }
  return col;
}

// 远处波纹更细密，落日倒影越靠近视点越分散。
vec3 sea(vec2 p) {
  float d = max(.0,-p.y);
  float scale = .055 + d;
  vec2 q = vec2(p.x*6./scale,25./scale);
  float ripple = .56*mist(q+vec2(seconds*.42,seconds*.72)) +
    .3*mist(q*vec2(2.,2.15)-seconds*.57)+.14*mist(q*vec2(7.,6.)+seconds*.83);
  vec3 col = mix(vec3(.51,.47,.655),vec3(.026,.1,.226),smoothstep(.0,.28,d));
  col += (ripple-.51) * vec3(.27,.35,.46);
  col += vec3(.4,.07,.012)*exp(-5.*abs(p.x)-5.*d);
  float x = abs(p.x + (ripple-.5)*(.12+1.2*d));
  float reflectSun = exp(-x*12.)*.75+exp(-x*43.)*1.55;
  col += vec3(1.,.59,.22) * reflectSun * (.16+smoothstep(.49,.71,ripple));
  col += vec3(.53,.7,.93)*smoothstep(.79,.92,ripple)*.54;
  return col;
}

// 保留两侧的亮部和画面纵深，中心的唱词区域落在较深的天空上。
void main(){
  vec2 p = vec2((vUv.x-.887)*aspect, vUv.y-.365);
  float altitude = .101-.072*travel;
  float sun = length(vec2(p.x,p.y-altitude));
  vec3 col = p.y > .0 ? sky(p,sun,altitude) : sea(p);
  float shelter = (1.-smoothstep(.66,.91,vUv.x))*smoothstep(.34,.56,vUv.y);
  col *= (1.-.37*shelter);
  col *= .54+.46*smoothstep(.0,.22,vUv.y);
  gl_FragColor = vec4(col,1.);
}
