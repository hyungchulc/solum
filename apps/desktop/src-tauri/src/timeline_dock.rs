//! Whether the macOS Dock is hidden while the Timeline is on screen, and giving
//! back the presentation options that were there before (#956).
//!
//! The decisions are plain values and tested on every system; `native_timeline`
//! asks the app for its options and sets the result on the main thread.

/// `NSApplicationPresentationAutoHideDock` (AppKit `NSApplication.h`, `1 << 0`):
/// the Dock shows itself when the pointer reaches its edge.
pub const AUTO_HIDE_DOCK: u64 = 1 << 0;
/// `NSApplicationPresentationHideDock` (`1 << 1`): the Dock is out of reach.
/// It cannot be combined with `AUTO_HIDE_DOCK`.
pub const HIDE_DOCK: u64 = 1 << 1;
/// `NSApplicationPresentationAutoHideToolbar` (`1 << 11`): valid only in full
/// screen with an auto-hidden menu bar, so it is dropped when hiding the Dock.
pub const AUTO_HIDE_TOOLBAR: u64 = 1 << 11;

/// The Dock is hidden only while the Timeline — never Quick Ask — is the window
/// on the screen for the person now, and Solum is the app in front. Reprise
/// (`MemoryOverlayController.updatePresentation`) does it under the same
/// conditions: a search-only panel leaves the Dock in place.
pub fn hides_dock(timeline: bool, presented: bool, active: bool) -> bool {
    timeline && presented && active
}

/// The presentation options Solum had before the Dock was hidden, so they can
/// be given back exactly. `Some` exactly while Solum holds the Dock hidden on
/// the Timeline's behalf.
#[derive(Debug)]
pub struct Dock {
    previous: Option<u64>,
}

impl Dock {
    pub const fn new() -> Self {
        Self { previous: None }
    }

    /// The options to set while the Timeline is on screen, with `current` as
    /// the app's options now, or `None` when they are already right.
    ///
    /// As Reprise does, the menu bar stays: `hideDock` is added and
    /// `autoHideDock` removed (they are mutually exclusive), and
    /// `autoHideToolbar` too. Only the first call keeps `current`; hiding
    /// again, or after the app was inactive for a moment, keeps the options
    /// that were there before the Timeline opened.
    pub fn hide(&mut self, current: u64) -> Option<u64> {
        self.previous.get_or_insert(current);
        let hidden = (current & !(AUTO_HIDE_DOCK | AUTO_HIDE_TOOLBAR)) | HIDE_DOCK;
        (hidden != current).then_some(hidden)
    }

    /// The options to put back, if Solum hid the Dock. They stay remembered
    /// until `restored` says they reached the app.
    pub fn previous(&self) -> Option<u64> {
        self.previous
    }

    /// Forgets what was there before, after `previous` has been put back.
    /// The next `hide` remembers whatever is in place then.
    pub fn restored(&mut self) {
        self.previous = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AUTO_HIDE_MENU_BAR: u64 = 1 << 2;
    const FULL_SCREEN: u64 = 1 << 10;

    #[test]
    fn only_a_presented_timeline_in_the_active_app_hides_the_dock() {
        assert!(hides_dock(true, true, true));
        // Quick Ask is a small panel and leaves the Dock in place.
        assert!(!hides_dock(false, true, true));
        // Opening, closing, parked, hidden or failed: not on screen.
        assert!(!hides_dock(true, false, true));
        // Another app is in front, or a system dialog took the app's activity.
        assert!(!hides_dock(true, true, false));
    }

    #[test]
    fn hiding_gives_back_the_users_own_dock_setting_exactly() {
        let mut dock = Dock::new();
        let before = AUTO_HIDE_DOCK | AUTO_HIDE_MENU_BAR;
        assert_eq!(dock.previous(), None);
        assert_eq!(dock.hide(before), Some(HIDE_DOCK | AUTO_HIDE_MENU_BAR));
        assert_eq!(dock.previous(), Some(before));
        // Already hidden: nothing to set again, and the first options are kept.
        assert_eq!(dock.hide(HIDE_DOCK | AUTO_HIDE_MENU_BAR), None);
        assert_eq!(dock.previous(), Some(before));
        dock.restored();
        assert_eq!(dock.previous(), None);
        // A second restore has nothing to give back.
        assert_eq!(dock.previous(), None);
    }

    #[test]
    fn hiding_again_after_a_restore_remembers_what_is_there_then() {
        let mut dock = Dock::new();
        assert_eq!(dock.hide(0), Some(HIDE_DOCK));
        dock.restored();
        assert_eq!(dock.previous(), None);
        assert_eq!(dock.hide(AUTO_HIDE_DOCK), Some(HIDE_DOCK));
        assert_eq!(dock.previous(), Some(AUTO_HIDE_DOCK));
        dock.restored();
    }

    #[test]
    fn hidden_options_never_hold_both_dock_flags_or_the_toolbar_flag() {
        for before in [
            0,
            AUTO_HIDE_DOCK,
            AUTO_HIDE_MENU_BAR | AUTO_HIDE_DOCK,
            FULL_SCREEN | AUTO_HIDE_MENU_BAR | AUTO_HIDE_TOOLBAR | AUTO_HIDE_DOCK,
            HIDE_DOCK,
            HIDE_DOCK | AUTO_HIDE_MENU_BAR,
        ] {
            let mut dock = Dock::new();
            let hidden = dock.hide(before).unwrap_or(before);
            assert_ne!(hidden & HIDE_DOCK, 0, "before {before:#x}");
            assert_eq!(hidden & AUTO_HIDE_DOCK, 0, "before {before:#x}");
            assert_eq!(hidden & AUTO_HIDE_TOOLBAR, 0, "before {before:#x}");
            // Everything else stays as it was.
            let kept = !(HIDE_DOCK | AUTO_HIDE_DOCK | AUTO_HIDE_TOOLBAR);
            assert_eq!(
                hidden & kept,
                before & kept,
                "before {before:#x}"
            );
        }
    }

    #[test]
    fn the_dock_comes_back_when_the_timeline_parks_or_switches_to_quick_ask() {
        let mut dock = Dock::new();
        let before = AUTO_HIDE_DOCK;
        // Timeline opens.
        assert_eq!(dock.hide(before), Some(HIDE_DOCK));
        // Parked, hidden on blur, closed or failed: back as it was.
        dock.restored();
        assert_eq!(dock.previous(), None);
        // Shown again from the warm window: hidden again.
        assert_eq!(dock.hide(before), Some(HIDE_DOCK));
        // Switched to Quick Ask: given back before the compact window shows,
        // and Quick Ask leaves the Dock in place.
        dock.restored();
        assert!(!hides_dock(false, true, true));
        assert_eq!(dock.hide(before), Some(HIDE_DOCK));
        // Another app came forward and the Timeline is still up: given back,
        // then hidden again when Solum is active once more.
        dock.restored();
        assert_eq!(dock.previous(), None);
        assert_eq!(dock.hide(before), Some(HIDE_DOCK));
        // The Timeline left for good.
        dock.restored();
        assert_eq!(dock.previous(), None);
    }
}
