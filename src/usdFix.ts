import { USDComposer } from 'three/examples/jsm/loaders/usd/USDComposer.js';

/**
 * three's USDComposer takes the *first* texCoord primvar it meets as UV0. In USDC files
 * the field order is arbitrary (e.g. "TiledSecond" before "st"), so textures end up on the
 * wrong UV set. Prefer the conventional names and expose the next set as uv1.
 */
const PREFERRED = ['primvars:st', 'primvars:st0', 'primvars:UVMap', 'primvars:map1', 'primvars:uv', 'primvars:UVW'];

function uvPrimvars(fields: Record<string, any>): string[] {
  const found: string[] = [];
  for (const key in fields) {
    if (!key.startsWith('primvars:')) continue;
    if (key.endsWith(':typeName') || key.endsWith(':elementSize') || key.endsWith(':indices') || key.endsWith(':interpolation')) continue;
    if (key.includes('skel:')) continue;
    const type = fields[key + ':typeName'];
    if ((type && String(type).includes('texCoord')) || PREFERRED.includes(key) || key === 'primvars:st1') found.push(key);
  }
  const rank = (k: string) => {
    const i = PREFERRED.indexOf(k);
    return i < 0 ? PREFERRED.length + found.indexOf(k) : i;
  };
  return found.sort((a, b) => rank(a) - rank(b));
}

const proto = (USDComposer as any).prototype;
proto._findUVPrimvar = function (fields: Record<string, any>) {
  const k = uvPrimvars(fields)[0];
  return k ? { uvs: fields[k], uvIndices: fields[k + ':indices'] } : { uvs: undefined, uvIndices: undefined };
};
proto._findUV2Primvar = function (fields: Record<string, any>) {
  const list = uvPrimvars(fields);
  const k = list.includes('primvars:st1') && list[0] !== 'primvars:st1' ? 'primvars:st1' : list[1];
  return k ? { uvs2: fields[k], uv2Indices: fields[k + ':indices'] } : { uvs2: undefined, uv2Indices: undefined };
};
