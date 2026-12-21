//! Desktop focus and edge widget visibility. A background desktop can remain
//! visible while the edge is hidden, pinned or showing a temporary notice.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Hidden,
    Tab,
    Compact,
    /// The desktop has focus. Suppress the edge.
    Open,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// Toggle from the hotkey or tray.
    Summon,
    /// Explicit open from the launcher, a tray command or a notice.
    Open,
    Dismiss,
    Activated,
    FocusLost,
    Activity,
    Idle,
    ShowRequest,
    ApprovalNeeded,
    ApprovalResolved,
    TogglePin,
    SetAlwaysShowTab(bool),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    Unchanged,
    Take,
    Release,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outcome {
    pub mode: Mode,
    pub mode_changed: bool,
    pub focus: Focus,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct PanelState {
    focused: bool,
    pinned: bool,
    always_show_tab: bool,
    notice: bool,
    approvals: usize,
}

impl PanelState {
    pub fn new(always_show_tab: bool, pinned: bool) -> Self {
        Self {
            always_show_tab,
            pinned,
            ..Self::default()
        }
    }

    pub fn mode(&self) -> Mode {
        if self.focused {
            Mode::Open
        // A waiting approval keeps the always-on-top notice up until it is answered:
        // the desktop may be minimized, behind other windows or on another screen.
        } else if self.approvals > 0 || self.pinned || self.notice {
            Mode::Compact
        } else if self.always_show_tab {
            Mode::Tab
        } else {
            Mode::Hidden
        }
    }

    pub fn step(&mut self, event: Event) -> Outcome {
        let before = self.mode();
        let mut focus = Focus::Unchanged;
        match event {
            Event::Open | Event::Summon => {
                if event == Event::Summon && self.focused {
                    return self.step(Event::Dismiss);
                }
                self.focused = true;
                focus = Focus::Take;
            }
            Event::Dismiss => {
                if self.approvals == 0 && self.focused {
                    self.focused = false;
                    focus = Focus::Release;
                }
            }
            Event::Activated => self.focused = true,
            Event::FocusLost => self.focused = false,
            Event::ShowRequest => {}
            Event::Activity => self.notice = true,
            Event::Idle => self.notice = false,
            Event::ApprovalNeeded => self.approvals += 1,
            Event::ApprovalResolved => self.approvals = self.approvals.saturating_sub(1),
            Event::TogglePin => self.pinned = !self.pinned,
            Event::SetAlwaysShowTab(on) => self.always_show_tab = on,
        }
        let mode = self.mode();
        if mode == Mode::Open {
            self.notice = false;
        }
        Outcome {
            mode,
            mode_changed: before != mode,
            focus,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(state: &mut PanelState, events: &[Event]) -> Outcome {
        events.iter().map(|e| state.step(*e)).last().unwrap()
    }

    #[test]
    fn idle_panel_is_hidden_by_default() {
        assert_eq!(PanelState::default().mode(), Mode::Hidden);
        assert_eq!(PanelState::new(true, false).mode(), Mode::Tab);
        assert_eq!(PanelState::new(false, true).mode(), Mode::Compact);
    }

    #[test]
    fn summon_opens_and_takes_focus_then_summon_again_closes_and_releases() {
        let mut s = PanelState::default();
        let o = s.step(Event::Summon);
        assert_eq!((o.mode, o.focus), (Mode::Open, Focus::Take));
        let o = s.step(Event::Summon);
        assert_eq!((o.mode, o.focus), (Mode::Hidden, Focus::Release));
    }

    #[test]
    fn esc_closes_to_the_resting_mode_and_hands_focus_back() {
        let mut s = PanelState::new(true, false);
        s.step(Event::Summon);
        let o = s.step(Event::Dismiss);
        assert_eq!((o.mode, o.focus), (Mode::Tab, Focus::Release));
    }

    #[test]
    fn clicking_away_restores_the_edge_even_when_pinned() {
        let mut s = PanelState::default();
        s.step(Event::Summon);
        assert_eq!(s.step(Event::FocusLost).mode, Mode::Hidden);

        let mut pinned = PanelState::new(false, true);
        pinned.step(Event::Summon);
        assert_eq!(pinned.step(Event::FocusLost).mode, Mode::Compact);
    }

    #[test]
    fn taskbar_activation_dismisses_the_edge_notice_without_requesting_focus() {
        let mut state = PanelState::default();
        state.step(Event::Activity);
        let o = state.step(Event::Activated);
        assert_eq!((o.mode, o.focus), (Mode::Open, Focus::Unchanged));
        assert_eq!(state.step(Event::Idle).mode, Mode::Open);
        assert_eq!(state.step(Event::FocusLost).mode, Mode::Hidden);
    }

    #[test]
    fn passive_events_never_take_focus() {
        let mut s = PanelState::default();
        for e in [
            Event::Activity,
            Event::ShowRequest,
            Event::ApprovalNeeded,
            Event::Idle,
        ] {
            assert_ne!(s.step(e).focus, Focus::Take, "{e:?}");
        }
    }

    #[test]
    fn activity_shows_the_ticker_and_idle_hides_it_again() {
        let mut s = PanelState::default();
        assert_eq!(s.step(Event::Activity).mode, Mode::Compact);
        assert_eq!(s.step(Event::Idle).mode, Mode::Hidden);
    }

    #[test]
    fn idle_does_not_hide_a_pinned_ticker() {
        let mut s = PanelState::new(false, true);
        run(&mut s, &[Event::Activity, Event::Idle]);
        assert_eq!(s.mode(), Mode::Compact);
    }

    #[test]
    fn activity_never_shrinks_an_open_panel() {
        let mut s = PanelState::default();
        s.step(Event::Summon);
        assert_eq!(s.step(Event::Activity).mode, Mode::Open);
        assert_eq!(s.step(Event::Idle).mode, Mode::Open);
    }

    #[test]
    fn approval_shows_the_notice_without_focus_until_it_is_answered() {
        let mut s = PanelState::default();
        let o = s.step(Event::ApprovalNeeded);
        assert_eq!((o.mode, o.focus), (Mode::Compact, Focus::Unchanged));
        assert_eq!(s.step(Event::Idle).mode, Mode::Compact);
        assert_eq!(s.step(Event::Dismiss).mode, Mode::Compact);
        assert_eq!(s.step(Event::ApprovalResolved).mode, Mode::Hidden);
    }

    #[test]
    fn a_focused_desktop_answers_the_approval_and_the_notice_returns_when_it_loses_focus() {
        let mut s = PanelState::default();
        s.step(Event::ApprovalNeeded);
        assert_eq!(s.step(Event::Open).mode, Mode::Open);
        assert_eq!(
            s.step(Event::Dismiss).mode,
            Mode::Open,
            "esc keeps the prompt"
        );
        assert_eq!(s.step(Event::FocusLost).mode, Mode::Compact);
    }

    #[test]
    fn resolving_an_approval_keeps_a_panel_the_user_is_working_in() {
        let mut s = PanelState::default();
        s.step(Event::ApprovalNeeded);
        s.step(Event::Activated);
        assert_eq!(s.step(Event::ApprovalResolved).mode, Mode::Open);
    }

    #[test]
    fn opening_from_the_launcher_does_not_toggle_a_focused_desktop() {
        let mut s = PanelState::default();
        s.step(Event::Activated);
        let o = s.step(Event::Open);
        assert_eq!((o.mode, o.focus), (Mode::Open, Focus::Take));
    }

    #[test]
    fn an_unfocused_desktop_returns_to_idle_only_after_the_last_approval() {
        let mut s = PanelState::default();
        run(
            &mut s,
            &[
                Event::Activated,
                Event::ApprovalNeeded,
                Event::ApprovalNeeded,
                Event::FocusLost,
            ],
        );
        assert_eq!(s.step(Event::ApprovalResolved).mode, Mode::Compact);
        assert_eq!(s.step(Event::ApprovalResolved).mode, Mode::Hidden);
        assert_eq!(s.step(Event::Activity).mode, Mode::Compact);
    }

    #[test]
    fn unpinning_keeps_an_active_notice_until_it_expires() {
        let mut s = PanelState::new(false, true);
        s.step(Event::Activity);
        assert_eq!(s.step(Event::TogglePin).mode, Mode::Compact);
        assert_eq!(s.step(Event::Idle).mode, Mode::Hidden);
    }

    #[test]
    fn pin_toggles_the_resting_mode() {
        let mut s = PanelState::default();
        assert_eq!(s.step(Event::TogglePin).mode, Mode::Compact);
        assert_eq!(s.step(Event::TogglePin).mode, Mode::Hidden);
    }

    #[test]
    fn always_show_tab_setting_applies_immediately() {
        let mut s = PanelState::default();
        assert_eq!(s.step(Event::SetAlwaysShowTab(true)).mode, Mode::Tab);
        assert_eq!(s.step(Event::SetAlwaysShowTab(false)).mode, Mode::Hidden);
    }
}
