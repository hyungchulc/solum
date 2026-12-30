//! What a position of macOS means before the window gets it. Plain Rust, so it is tested on every system.
//! The rounding is the one of `packages/core/src/connectors/position.ts`, and both are tested with its `position.cases.json`.
use serde::Serialize;

/// How the Mac itself is about its location. Never a guess: a value that is not known stays unknown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LocationPermission {
    NotAsked,
    Restricted,
    Denied,
    Allowed,
    ServicesOff,
    Unknown,
}

/// The switch for the whole Mac comes first, because macOS then calls every app denied.
pub fn permission(services: bool, status: i32) -> LocationPermission {
    match (services, status) {
        (false, _) => LocationPermission::ServicesOff,
        (_, 0) => LocationPermission::NotAsked,
        (_, 1) => LocationPermission::Restricted,
        (_, 2) => LocationPermission::Denied,
        (_, 3) => LocationPermission::Allowed,
        _ => LocationPermission::Unknown,
    }
}

/// Why there is no position.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Nowhere {
    NotAsked,
    Denied,
    Restricted,
    ServicesOff,
    Timeout,
    Unknown,
}

/// None when a position may be asked for.
pub fn refusal(permission: LocationPermission) -> Option<Nowhere> {
    match permission {
        LocationPermission::Allowed => None,
        LocationPermission::NotAsked => Some(Nowhere::NotAsked),
        LocationPermission::Restricted => Some(Nowhere::Restricted),
        LocationPermission::Denied => Some(Nowhere::Denied),
        LocationPermission::ServicesOff => Some(Nowhere::ServicesOff),
        LocationPermission::Unknown => Some(Nowhere::Unknown),
    }
}

/// As CoreLocation gives it. `full` is whether macOS allows this app the exact position.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct RawPosition {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: f64,
    /// Seconds since 1970.
    pub at: f64,
    pub full: i32,
}

/// Times are milliseconds since 1970.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Position {
    pub latitude: f64,
    pub longitude: f64,
    pub accuracy: f64,
    pub at: u64,
    pub read: u64,
    pub exact: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Whereabouts {
    Position(Position),
    Nowhere(Nowhere),
}

const DEGREE_KM: f64 = 111.32;
/// In hundredths of a degree. Each divides 180 degrees.
const STEPS: [f64; 12] = [
    1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 200.0, 500.0, 1000.0, 2000.0, 4500.0,
];

/// About a kilometre. Degrees of longitude get narrower towards the poles, so the grid gets wider there.
/// Adding 0.0 makes -0.0 a plain zero.
fn coarse(latitude: f64, longitude: f64, accuracy: f64) -> (f64, f64, f64) {
    let north = (latitude * 100.0).round();
    let wide = (north / 100.0 * std::f64::consts::PI / 180.0).cos() * DEGREE_KM / 100.0;
    let step = STEPS.into_iter().find(|step| step * wide >= 0.7);
    // At a pole there is no longitude.
    let east = step.map_or(0.0, |step| (longitude * 100.0 / step).round() * step);
    let east = if east == -18000.0 { 18000.0 } else { east };
    let added = (DEGREE_KM / 100.0).hypot(step.unwrap_or(0.0) * wide) / 2.0 * 1000.0;
    (
        north / 100.0 + 0.0,
        east / 100.0 + 0.0,
        ((accuracy + added) / 1000.0).ceil() * 1000.0,
    )
}

/// The exact numbers go no further than here, unless the user has chosen them and macOS allows them.
pub fn whereabouts(raw: RawPosition, exact: bool, now: u64) -> Whereabouts {
    let RawPosition {
        latitude,
        longitude,
        accuracy,
        at,
        full,
    } = raw;
    let at = (at * 1000.0).round();
    // A negative accuracy is how CoreLocation says that the coordinates mean nothing. A NaN is in no range.
    if !(-90.0..=90.0).contains(&latitude)
        || !(-180.0..=180.0).contains(&longitude)
        || !(0.0..=10_000_000.0).contains(&accuracy)
        // A minute of a clock that was set in between.
        || !(0.0..=(now as f64 + 60_000.0)).contains(&at)
    {
        return Whereabouts::Nowhere(Nowhere::Unknown);
    }
    let exact = exact && full == 1;
    let (latitude, longitude, accuracy) = if exact {
        (latitude, longitude, accuracy)
    } else {
        coarse(latitude, longitude, accuracy)
    };
    Whereabouts::Position(Position {
        latitude,
        longitude,
        accuracy,
        at: (at as u64).min(now),
        read: now,
        exact,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1_798_635_900_000;
    const RAW: RawPosition = RawPosition {
        latitude: 59.332581,
        longitude: 18.064903,
        accuracy: 35.0,
        at: 1_798_635_900.0,
        full: 1,
    };

    #[test]
    fn rounds_as_the_other_side_does() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../packages/core/src/connectors/position.cases.json"
        ))
        .unwrap();
        for case in cases.as_array().unwrap() {
            let of = |key: &str| case[key].as_f64().unwrap();
            let (latitude, longitude, accuracy) =
                coarse(of("latitude"), of("longitude"), of("accuracy"));
            let wanted: Vec<f64> = case["coarse"]
                .as_array()
                .unwrap()
                .iter()
                .map(|n| n.as_f64().unwrap())
                .collect();
            assert_eq!(
                vec![latitude, longitude, accuracy],
                wanted,
                "{}",
                case["name"]
            );
            assert!(!latitude.is_sign_negative() || latitude != 0.0);
            assert!(!longitude.is_sign_negative() || longitude != 0.0);
            let again = coarse(latitude, longitude, 0.0);
            assert_eq!(
                (again.0, again.1),
                (latitude, longitude),
                "{}",
                case["name"]
            );
        }
    }
    #[test]
    fn gives_the_exact_numbers_only_when_the_user_and_macos_both_do() {
        for (wanted, full, exact) in [
            (true, 1, true),
            (true, 0, false),
            (false, 1, false),
            (true, -1, false),
        ] {
            let Whereabouts::Position(position) =
                whereabouts(RawPosition { full, ..RAW }, wanted, NOW)
            else {
                panic!()
            };
            assert_eq!(position.exact, exact);
            assert_eq!(position.latitude, if exact { 59.332581 } else { 59.33 });
        }
        let text = serde_json::to_string(&whereabouts(RAW, false, NOW)).unwrap();
        assert_eq!(
            text,
            r#"{"position":{"latitude":59.33,"longitude":18.06,"accuracy":1000.0,"at":1798635900000,"read":1798635900000,"exact":false}}"#
        );
    }
    #[test]
    fn keeps_the_time_of_an_old_one_and_takes_no_nonsense() {
        let Whereabouts::Position(old) = whereabouts(
            RawPosition {
                at: RAW.at - 2520.0,
                ..RAW
            },
            false,
            NOW,
        ) else {
            panic!()
        };
        assert_eq!(old.read - old.at, 42 * 60_000);
        let Whereabouts::Position(ahead) = whereabouts(
            RawPosition {
                at: RAW.at + 30.0,
                ..RAW
            },
            false,
            NOW,
        ) else {
            panic!()
        };
        assert_eq!(ahead.at, NOW);
        for wrong in [
            RawPosition {
                accuracy: -1.0,
                ..RAW
            },
            RawPosition {
                latitude: f64::NAN,
                ..RAW
            },
            RawPosition {
                longitude: 181.0,
                ..RAW
            },
            RawPosition {
                at: RAW.at + 3600.0,
                ..RAW
            },
            RawPosition { at: -1.0, ..RAW },
        ] {
            assert_eq!(
                whereabouts(wrong, true, NOW),
                Whereabouts::Nowhere(Nowhere::Unknown)
            );
        }
        assert_eq!(
            serde_json::to_string(&Whereabouts::Nowhere(Nowhere::ServicesOff)).unwrap(),
            r#"{"nowhere":"services-off"}"#
        );
        assert_eq!(
            serde_json::to_string(&Nowhere::Timeout).unwrap(),
            r#""timeout""#
        );
    }
    #[test]
    fn asks_only_when_macos_allows_it_and_never_guesses() {
        use LocationPermission::*;
        for (services, status, wanted, why) in [
            (true, 0, NotAsked, Some(Nowhere::NotAsked)),
            (true, 1, Restricted, Some(Nowhere::Restricted)),
            (true, 2, Denied, Some(Nowhere::Denied)),
            (true, 3, Allowed, None),
            (true, 4, Unknown, Some(Nowhere::Unknown)),
            (true, -1, Unknown, Some(Nowhere::Unknown)),
            (false, 2, ServicesOff, Some(Nowhere::ServicesOff)),
            (false, 3, ServicesOff, Some(Nowhere::ServicesOff)),
        ] {
            assert_eq!(permission(services, status), wanted);
            assert_eq!(refusal(wanted), why);
        }
    }
}
