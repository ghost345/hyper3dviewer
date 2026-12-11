//! thumbtest <file> <out.png> [size]: render a preview the way Explorer would get it.
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let bytes = std::fs::read(&a[1]).expect("read");
    let ext = std::path::Path::new(&a[1]).extension().and_then(|e| e.to_str()).unwrap_or("");
    let size = a.get(3).and_then(|s| s.parse().ok()).unwrap_or(256);
    let t = std::time::Instant::now();
    match h3thumbs::render(&bytes, ext, size) {
        Some(img) => { img.save(&a[2]).expect("save"); println!("{} ok {:?}", a[1], t.elapsed()); }
        None => println!("{} no preview {:?}", a[1], t.elapsed()),
    }
}
