//! Small software rasterizer: perspective, z-buffer, 2x2 supersampling, simple studio shading.

use crate::scene::*;
use image::{imageops, Rgba, RgbaImage};

const SS: u32 = 2;

fn srgb_to_lin(c: u8) -> f32 {
    let c = c as f32 / 255.0;
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn lin_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

fn sample(t: &RgbaImage, uv: [f32; 2]) -> [f32; 4] {
    let (w, h) = (t.width() as f32, t.height() as f32);
    let x = (uv[0] - uv[0].floor()) * w;
    let y = (uv[1] - uv[1].floor()) * h;
    let p = t.get_pixel((x as u32).min(t.width() - 1), (y as u32).min(t.height() - 1));
    [srgb_to_lin(p[0]), srgb_to_lin(p[1]), srgb_to_lin(p[2]), p[3] as f32 / 255.0]
}

/// A picture stored in the file, letterboxed into a transparent square.
fn fit_picture(p: &RgbaImage, size: u32) -> RgbaImage {
    let k = size as f32 / p.width().max(p.height()) as f32;
    let (w, h) = (((p.width() as f32 * k).round() as u32).max(1), ((p.height() as f32 * k).round() as u32).max(1));
    let r = imageops::resize(p, w, h, imageops::FilterType::Triangle);
    let mut out = RgbaImage::new(size, size);
    imageops::overlay(&mut out, &r, ((size - w) / 2) as i64, ((size - h) / 2) as i64);
    out
}

pub fn render(scene: &Scene, size: u32) -> Option<RgbaImage> {
    if let Some(p) = &scene.picture {
        return Some(fit_picture(p, size));
    }
    if scene.tris.is_empty() && scene.points.is_empty() {
        return None;
    }
    // bounds
    let mut lo = [f32::MAX; 3];
    let mut hi = [f32::MIN; 3];
    let mut grow = |p: V3| {
        for i in 0..3 {
            if p[i].is_finite() {
                lo[i] = lo[i].min(p[i]);
                hi[i] = hi[i].max(p[i]);
            }
        }
    };
    for t in &scene.tris {
        for p in t.p { grow(p); }
    }
    for (p, _) in &scene.points { grow(*p); }
    if lo[0] > hi[0] { return None; }
    let center = mul(add(lo, hi), 0.5);
    let radius = (dot(sub(hi, lo), sub(hi, lo)).sqrt() * 0.5).max(1e-9);

    // camera like the viewer's default framing: front-right, slightly above
    let fwd = norm([-0.6, -0.45, -1.0]);
    let right = norm(cross(fwd, [0.0, 1.0, 0.0]));
    let up = cross(right, fwd);
    let dist = radius / (15f32.to_radians()).sin() * 1.05;
    let eye = sub(center, mul(fwd, dist));
    let view = |p: V3| -> V3 {
        let d = sub(p, eye);
        [dot(d, right), dot(d, up), dot(d, fwd)]
    };
    let near = dist - radius * 1.01;
    let near = near.max(radius * 1e-3);

    // projected extent for a tight fit
    let proj = |v: V3| -> [f32; 2] { [v[0] / v[2].max(near), v[1] / v[2].max(near)] };
    let (mut sx0, mut sy0, mut sx1, mut sy1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    let mut ext = |p: V3| {
        let q = proj(view(p));
        sx0 = sx0.min(q[0]); sy0 = sy0.min(q[1]); sx1 = sx1.max(q[0]); sy1 = sy1.max(q[1]);
    };
    for t in &scene.tris { for p in t.p { ext(p); } }
    for (p, _) in &scene.points { ext(*p); }
    let n = (size * SS) as f32;
    let span = (sx1 - sx0).max(sy1 - sy0).max(1e-12);
    let k = n * 0.9 / span;
    let (cx, cy) = ((sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5);
    let to_screen = |v: V3| -> [f32; 3] {
        let q = proj(v);
        [(q[0] - cx) * k + n * 0.5, n * 0.5 - (q[1] - cy) * k, v[2]]
    };

    let w = (size * SS) as usize;
    let mut zb = vec![f32::MAX; w * w];
    let mut cb = vec![[0f32; 4]; w * w];

    let l1 = norm(add(add(mul(right, -0.5), mul(up, 0.8)), mul(fwd, -0.6))); // key, upper left
    let l2 = norm(add(add(mul(right, 0.8), mul(up, 0.1)), mul(fwd, -0.3))); // fill, right
    let shade = |nrm: V3, alb: [f32; 4], vdir: V3| -> [f32; 4] {
        let mut nn = nrm;
        if dot(nn, vdir) > 0.0 { nn = mul(nn, -1.0); }
        let d1 = dot(nn, l1).max(0.0);
        let d2 = dot(nn, l2).max(0.0);
        let hemi = 0.5 + 0.5 * dot(nn, up);
        let h = norm(sub(l1, vdir));
        let spec = dot(nn, h).max(0.0).powf(40.0) * 0.12;
        let li = 0.18 + 0.22 * hemi + 0.85 * d1 + 0.3 * d2;
        [alb[0] * li + spec, alb[1] * li + spec, alb[2] * li + spec, alb[3]]
    };

    for t in &scene.tris {
        let v = [view(t.p[0]), view(t.p[1]), view(t.p[2])];
        if v.iter().any(|q| q[2] < near) { continue; }
        let s = [to_screen(v[0]), to_screen(v[1]), to_screen(v[2])];
        let area = (s[1][0] - s[0][0]) * (s[2][1] - s[0][1]) - (s[2][0] - s[0][0]) * (s[1][1] - s[0][1]);
        if area.abs() < 1e-12 || !area.is_finite() { continue; }
        let x0 = s.iter().map(|q| q[0]).fold(f32::MAX, f32::min).floor().max(0.0) as i32;
        let x1 = s.iter().map(|q| q[0]).fold(f32::MIN, f32::max).ceil().min(w as f32 - 1.0) as i32;
        let y0 = s.iter().map(|q| q[1]).fold(f32::MAX, f32::min).floor().max(0.0) as i32;
        let y1 = s.iter().map(|q| q[1]).fold(f32::MIN, f32::max).ceil().min(w as f32 - 1.0) as i32;
        if x0 > x1 || y0 > y1 { continue; }
        let fnorm = norm(cross(sub(t.p[1], t.p[0]), sub(t.p[2], t.p[0])));
        let mat = scene.materials.get(t.mat as usize);
        let base = mat.map(|m| m.color).unwrap_or([0.62, 0.62, 0.62, 1.0]);
        let tex = mat.and_then(|m| m.texture.as_ref());
        let iz = [1.0 / s[0][2], 1.0 / s[1][2], 1.0 / s[2][2]];
        let vdir = norm(sub(mul(add(add(t.p[0], t.p[1]), t.p[2]), 1.0 / 3.0), eye));
        for y in y0..=y1 {
            let py = y as f32 + 0.5;
            for x in x0..=x1 {
                let px = x as f32 + 0.5;
                let w0 = ((s[1][0] - px) * (s[2][1] - py) - (s[2][0] - px) * (s[1][1] - py)) / area;
                let w1 = ((s[2][0] - px) * (s[0][1] - py) - (s[0][0] - px) * (s[2][1] - py)) / area;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-5 || w1 < -1e-5 || w2 < -1e-5 { continue; }
                // perspective-correct weights
                let pw = [w0 * iz[0], w1 * iz[1], w2 * iz[2]];
                let sum = pw[0] + pw[1] + pw[2];
                let z = 1.0 / sum;
                let idx = y as usize * w + x as usize;
                if z >= zb[idx] { continue; }
                let b = [pw[0] / sum, pw[1] / sum, pw[2] / sum];
                let mut alb = base;
                if let (Some(tx), Some(uv)) = (tex, t.uv) {
                    let u = b[0] * uv[0][0] + b[1] * uv[1][0] + b[2] * uv[2][0];
                    let vv = b[0] * uv[0][1] + b[1] * uv[1][1] + b[2] * uv[2][1];
                    let c = sample(tx, [u, vv]);
                    alb = [alb[0] * c[0], alb[1] * c[1], alb[2] * c[2], alb[3] * c[3]];
                }
                if alb[3] < 0.35 { continue; } // cut-out / glass: skip, keep what is behind
                let nrm = match t.n {
                    Some(nn) => norm(add(add(mul(nn[0], b[0]), mul(nn[1], b[1])), mul(nn[2], b[2]))),
                    None => fnorm,
                };
                zb[idx] = z;
                let c = shade(nrm, alb, vdir);
                cb[idx] = [c[0], c[1], c[2], 1.0];
            }
        }
    }
    // points: small squares, depth-tested
    let pr = ((w as f32) / 300.0).max(1.0) as i32;
    for (p, col) in &scene.points {
        let v = view(*p);
        if v[2] < near { continue; }
        let s = to_screen(v);
        let (x, y) = (s[0] as i32, s[1] as i32);
        for yy in (y - pr)..=(y + pr) {
            for xx in (x - pr)..=(x + pr) {
                if xx < 0 || yy < 0 || xx >= w as i32 || yy >= w as i32 { continue; }
                let idx = yy as usize * w + xx as usize;
                if s[2] < zb[idx] {
                    zb[idx] = s[2];
                    cb[idx] = [col[0], col[1], col[2], 1.0];
                }
            }
        }
    }
    // resolve 2x2 → final, linear → sRGB, straight alpha
    let mut out = RgbaImage::new(size, size);
    for y in 0..size {
        for x in 0..size {
            let mut acc = [0f32; 4];
            for dy in 0..SS {
                for dx in 0..SS {
                    let c = cb[((y * SS + dy) as usize) * w + (x * SS + dx) as usize];
                    acc[0] += c[0] * c[3]; acc[1] += c[1] * c[3]; acc[2] += c[2] * c[3]; acc[3] += c[3];
                }
            }
            let a = acc[3] / (SS * SS) as f32;
            let px = if acc[3] > 0.0 {
                let inv = 1.0 / acc[3];
                [lin_to_srgb(acc[0] * inv), lin_to_srgb(acc[1] * inv), lin_to_srgb(acc[2] * inv)]
            } else { [0.0; 3] };
            out.put_pixel(x, y, Rgba([(px[0] * 255.0).round() as u8, (px[1] * 255.0).round() as u8, (px[2] * 255.0).round() as u8, (a * 255.0).round() as u8]));
        }
    }
    Some(out)
}

pub fn srgb_u8_to_linear(c: u8) -> f32 { srgb_to_lin(c) }
