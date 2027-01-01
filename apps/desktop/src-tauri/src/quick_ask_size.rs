//! Physical pixels. The top edge stays fixed when the list appears or disappears.
pub fn geometry(
    origin: (i32, i32),
    area: (u32, u32),
    scale: f64,
    content: u32,
) -> ((i32, i32), (u32, u32), u32) {
    let scale = if scale.is_finite() {
        scale.max(1.0)
    } else {
        1.0
    };
    let width = ((680.0 * scale) as u32).min(area.0);
    let limit = (u64::from(area.1) * 2 / 3).max(1) as u32;
    let height = ((f64::from(content) * scale).ceil() as u32).clamp(1, limit);
    let x = origin.0.saturating_add(((area.0 - width) / 2) as i32);
    let y = origin.1.saturating_add((area.1 / 5) as i32);
    ((x, y), (width, height), (f64::from(limit) / scale) as u32)
}

#[cfg(test)]
mod tests {
    use super::geometry;

    #[test]
    fn opening_growing_and_clearing_hold_the_top_edge_on_the_selected_display() {
        let panel = |height| geometry((-1920, 48), (1840, 1000), 2.0, height);
        assert_eq!(panel(56), ((-1680, 248), (1360, 112), 333));
        assert_eq!(panel(120), ((-1680, 248), (1360, 240), 333));
        assert_eq!(panel(u32::MAX), ((-1680, 248), (1360, 666), 333));
        assert_eq!(panel(56).0, panel(333).0);
    }

    #[test]
    fn stays_within_a_small_work_area_and_rounds_fractional_pixels_up() {
        assert_eq!(
            geometry((0, 0), (320, 280), 1.0, 500),
            ((0, 56), (320, 186), 186)
        );
        assert_eq!(
            geometry((0, 0), (1200, 900), 1.25, 57),
            ((175, 180), (850, 72), 480)
        );
    }
}
