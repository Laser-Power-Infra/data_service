// sqlx::migrate! reads migrations/ at compile time: without this, a build that reuses target/ (the image's cache)
// misses a migration added with no change to src/.
fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
