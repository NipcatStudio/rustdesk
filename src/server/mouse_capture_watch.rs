use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Sample {
    Unknown,
    Released,
    Candidate(usize),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum State {
    Unknown = 0,
    Released = 1,
    Captured = 2,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Bounds(pub i32, pub i32, pub i32, pub i32);

impl Bounds {
    fn valid(self) -> bool {
        self.0 < self.2 && self.1 < self.3
    }

    fn contains_center(self, other: Self) -> bool {
        let x = i64::from(other.0) + i64::from(other.2);
        let y = i64::from(other.1) + i64::from(other.3);
        x >= 2 * i64::from(self.0)
            && x < 2 * i64::from(self.2)
            && y >= 2 * i64::from(self.1)
            && y < 2 * i64::from(self.3)
    }

    fn contains_with_frame_tolerance(self, inner: Self) -> bool {
        const FRAME: i32 = 8;
        inner.0 >= self.0.saturating_sub(FRAME)
            && inner.1 >= self.1.saturating_sub(FRAME)
            && inner.2 <= self.2.saturating_add(FRAME)
            && inner.3 <= self.3.saturating_add(FRAME)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CursorVisibility {
    Unknown,
    Visible,
    Hidden,
}

pub(crate) fn cursor_visibility(flags: u32, has_shape: bool) -> CursorVisibility {
    if flags & 2 != 0 {
        CursorVisibility::Unknown // CURSOR_SUPPRESSED (e.g. touch input)
    } else if flags & 1 != 0 && has_shape {
        CursorVisibility::Visible
    } else {
        // SetCursor(NULL) also hides the cursor even with a nonnegative show count.
        CursorVisibility::Hidden
    }
}

pub(crate) fn hidden_cursor_sample(
    hwnd: usize,
    clip: Bounds,
    desktop: Bounds,
    foreground: Bounds,
    display: Bounds,
    owns_capture: bool,
) -> Sample {
    if ![clip, desktop, foreground, display]
        .into_iter()
        .all(Bounds::valid)
    {
        return Sample::Unknown;
    }
    if clip == desktop {
        if !owns_capture {
            return Sample::Released;
        }
        return if display.contains_center(foreground) {
            Sample::Candidate(hwnd)
        } else {
            Sample::Unknown
        };
    }
    if display.contains_center(clip)
        && foreground.contains_center(clip)
        && (owns_capture || foreground.contains_with_frame_tolerance(clip))
    {
        Sample::Candidate(hwnd)
    } else {
        Sample::Unknown
    }
}

#[derive(Default)]
pub(super) struct Watch {
    pub token: u32,
    candidate: Option<usize>,
    captured_window: Option<usize>,
    last: Option<(State, Instant)>,
}

impl Watch {
    pub fn subscribe(&mut self, token: u32) {
        if token != 0 && self.token != token {
            *self = Self {
                token,
                ..Self::default()
            };
        }
    }

    pub fn unsubscribe(&mut self, token: u32) {
        if self.token == token {
            *self = Self::default();
        }
    }

    pub fn update(&mut self, sample: Sample, now: Instant) -> Option<State> {
        let previous = self.candidate.take();
        let state = match sample {
            Sample::Unknown => State::Unknown,
            Sample::Released => {
                self.captured_window = None;
                State::Released
            }
            Sample::Candidate(window) => {
                self.candidate = Some(window);
                if self.captured_window.is_some_and(|old| old != window) {
                    // Never extend a local lock into another foreground window.
                    self.captured_window = None;
                    State::Released
                } else if previous == Some(window) {
                    self.captured_window = Some(window);
                    State::Captured
                } else {
                    State::Unknown
                }
            }
        };
        if self.last.is_some_and(|(last, at)| {
            last == state && now.saturating_duration_since(at) < Duration::from_millis(250)
        }) {
            return None;
        }
        self.last = Some((state, now));
        Some(state)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_requires_two_matching_samples_and_releases_immediately() {
        let mut watch = Watch::default();
        let now = Instant::now();
        assert_eq!(watch.update(Sample::Released, now), Some(State::Released));
        assert_eq!(
            watch.update(Sample::Candidate(1), now),
            Some(State::Unknown)
        );
        assert_eq!(watch.update(Sample::Candidate(2), now), None);
        assert_eq!(
            watch.update(Sample::Candidate(2), now),
            Some(State::Captured)
        );
        assert_eq!(watch.update(Sample::Candidate(2), now), None);
        assert_eq!(
            watch.update(Sample::Candidate(2), now + Duration::from_millis(250)),
            Some(State::Captured)
        );
        assert_eq!(watch.update(Sample::Unknown, now), Some(State::Unknown));
        assert_eq!(watch.update(Sample::Candidate(2), now), None);
        assert_eq!(
            watch.update(Sample::Candidate(3), now),
            Some(State::Released)
        );
        assert_eq!(
            watch.update(Sample::Candidate(3), now),
            Some(State::Captured)
        );
        assert_eq!(watch.update(Sample::Released, now), Some(State::Released));
    }

    #[test]
    fn null_shape_detects_hidden_cursor_with_show_flag() {
        assert_eq!(cursor_visibility(1, false), CursorVisibility::Hidden);
        assert_eq!(cursor_visibility(1, true), CursorVisibility::Visible);
        assert_eq!(cursor_visibility(2, false), CursorVisibility::Unknown);
    }

    #[test]
    fn accepts_frame_border_and_foreground_capture_but_not_another_display() {
        let left = Bounds(-3840, 0, 0, 2160);
        let right = Bounds(0, 0, 3840, 2160);
        let desktop = Bounds(-3840, 0, 3840, 2160);
        let foreground = Bounds(-3600, 0, -500, 2100);
        let clip = Bounds(-3602, 0, -500, 2100);
        assert_eq!(
            hidden_cursor_sample(1, clip, desktop, foreground, left, false),
            Sample::Candidate(1)
        );
        assert_eq!(
            hidden_cursor_sample(1, clip, desktop, foreground, right, true),
            Sample::Unknown
        );
        assert_eq!(
            hidden_cursor_sample(1, left, left, left, left, true),
            Sample::Candidate(1)
        );
        assert_eq!(
            hidden_cursor_sample(1, left, left, left, left, false),
            Sample::Released
        );
        // Full-desktop clip with active Win32 capture follows the capturing window's display.
        assert_eq!(
            hidden_cursor_sample(1, desktop, desktop, foreground, left, true),
            Sample::Candidate(1)
        );
        assert_eq!(
            hidden_cursor_sample(1, desktop, desktop, foreground, right, true),
            Sample::Unknown
        );
        assert_eq!(
            hidden_cursor_sample(1, desktop, desktop, foreground, left, false),
            Sample::Released
        );
    }

    #[test]
    fn old_unsubscribe_does_not_stop_new_watch() {
        let mut watch = Watch::default();
        watch.subscribe(20);
        watch.subscribe(30);
        watch.unsubscribe(20);
        assert_eq!(watch.token, 30);
        watch.unsubscribe(30);
        assert_eq!(watch.token, 0);
    }
}
