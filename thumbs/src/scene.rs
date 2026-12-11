//! Minimal scene: world-space triangles with normals, UVs and a material index.

use image::RgbaImage;

pub type V3 = [f32; 3];

#[derive(Clone)]
pub struct Material {
    pub color: [f32; 4], // linear RGBA
    pub texture: Option<RgbaImage>, // sRGB base color
}

impl Default for Material {
    fn default() -> Self {
        Material { color: [0.62, 0.62, 0.62, 1.0], texture: None }
    }
}

#[derive(Clone, Copy)]
pub struct Tri {
    pub p: [V3; 3],
    pub n: Option<[V3; 3]>,
    pub uv: Option<[[f32; 2]; 3]>,
    pub mat: u32,
}

#[derive(Default)]
pub struct Scene {
    pub tris: Vec<Tri>,
    pub materials: Vec<Material>,
    /// A ready-made picture stored in the file (3MF, .blend): used instead of rendering.
    pub picture: Option<RgbaImage>,
    /// Draw vertices as dots (point clouds).
    pub points: Vec<(V3, [f32; 3])>,
}

impl Scene {
    pub fn is_empty(&self) -> bool {
        self.tris.is_empty() && self.picture.is_none() && self.points.is_empty()
    }
    pub fn add_material(&mut self, m: Material) -> u32 {
        self.materials.push(m);
        (self.materials.len() - 1) as u32
    }
}

pub fn sub(a: V3, b: V3) -> V3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
pub fn add(a: V3, b: V3) -> V3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
pub fn mul(a: V3, k: f32) -> V3 { [a[0] * k, a[1] * k, a[2] * k] }
pub fn dot(a: V3, b: V3) -> f32 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
pub fn cross(a: V3, b: V3) -> V3 { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
pub fn norm(a: V3) -> V3 {
    let l = dot(a, a).sqrt();
    if l > 1e-20 { mul(a, 1.0 / l) } else { [0.0, 1.0, 0.0] }
}

/// Column-major 4x4 transform (glTF layout).
pub type M4 = [[f32; 4]; 4];
pub const IDENTITY: M4 = [[1., 0., 0., 0.], [0., 1., 0., 0.], [0., 0., 1., 0.], [0., 0., 0., 1.]];
pub fn mm(a: &M4, b: &M4) -> M4 {
    let mut r = [[0f32; 4]; 4];
    for c in 0..4 {
        for row in 0..4 {
            r[c][row] = (0..4).map(|k| a[k][row] * b[c][k]).sum();
        }
    }
    r
}
pub fn xf_point(m: &M4, p: V3) -> V3 {
    [
        m[0][0] * p[0] + m[1][0] * p[1] + m[2][0] * p[2] + m[3][0],
        m[0][1] * p[0] + m[1][1] * p[1] + m[2][1] * p[2] + m[3][1],
        m[0][2] * p[0] + m[1][2] * p[1] + m[2][2] * p[2] + m[3][2],
    ]
}
pub fn xf_dir(m: &M4, p: V3) -> V3 {
    // good enough for thumbnails (no inverse-transpose for non-uniform scale)
    norm([
        m[0][0] * p[0] + m[1][0] * p[1] + m[2][0] * p[2],
        m[0][1] * p[0] + m[1][1] * p[1] + m[2][1] * p[2],
        m[0][2] * p[0] + m[1][2] * p[1] + m[2][2] * p[2],
    ])
}
