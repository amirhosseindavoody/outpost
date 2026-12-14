//! Git history graph lanes.
//!
//! [`layout`] walks commits in topology order, newest first, and assigns each
//! commit a column plus the strokes a row needs to draw. Active lanes are a
//! `Vec<Option<(String, u16)>>`: the expected next commit id, and a stable
//! color index. `None` is a free column. Trailing free columns are dropped
//! after every row.
//!
//! # Strokes
//!
//! A row may carry more than one [`GraphLane`] in the same column when a
//! vertical stroke and a connector share that column. Entries are ordered by
//! column, then by [`LaneKind`].
//!
//! * [`LaneKind::Pass`] — vertical line continuing through this row. Emitted
//!   for every lane that is still active and does not meet the commit dot.
//!   Also emitted together with [`LaneKind::ForkOut`] when an extra parent is
//!   already the expected commit of some other lane: that lane keeps going
//!   down, and the connector joins it to the dot.
//! * [`LaneKind::Start`] — line begins at this row and goes down. Used for the
//!   commit's own lane when the first parent continues in that lane (whether
//!   or not a stroke already arrived from above), and for a column opened for
//!   an extra parent.
//! * [`LaneKind::ForkOut`] — connector from the commit dot to the column of an
//!   extra parent. The target is either a lane that already expects that
//!   parent, or the leftmost free column opened for it (new color).
//! * [`LaneKind::End`] — line coming from above ends at the dot. This is the
//!   commit's own lane when that lane already expected this commit and the
//!   commit has no parent. A commit lane that was just opened has no incoming
//!   stroke, so it is not an `End` (a root with no predecessor has a dot and
//!   no stroke).
//! * [`LaneKind::MergeIn`] — another lane from above converges into the dot.
//!   Every lane that expected this commit, except the leftmost one, is a
//!   `MergeIn` and then becomes free. The leftmost match is the commit lane.

/// One history row: the commit's column and the strokes drawn on that row.
#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GraphRow {
    /// Column of this commit's dot.
    pub lane: u16,
    /// Strokes for this row, ordered by column then [`LaneKind`].
    pub lanes: Vec<GraphLane>,
}

/// One stroke on a history row.
#[allow(dead_code)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GraphLane {
    /// Column this stroke occupies or connects to.
    pub column: u16,
    /// Stable color index for the stroke. Callers may wrap it for a palette.
    pub color: u16,
    /// What to draw. See the module docs.
    pub kind: LaneKind,
}

/// Stroke drawn for one lane column on a single history row.
///
/// See the module-level docs for which situation produces each variant.
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LaneKind {
    /// Vertical line continuing through the row at this column.
    Pass,
    /// Line begins at this row and goes down.
    ///
    /// The commit's own lane uses this when the first parent continues there.
    /// A column opened for a merge's extra parent uses this as well.
    Start,
    /// Line coming from above ends at the dot.
    ///
    /// The commit's own lane is `End` only when a lane already expected this
    /// commit and the commit has no parent. A newly opened lane is not `End`.
    End,
    /// Another lane from above converges into the commit dot.
    MergeIn,
    /// Connector from the commit dot to an extra parent's column.
    ForkOut,
}

/// Lay out graph lanes for `commits` in topology order, newest first.
///
/// Each item is `(commit sha, parent shas)`. The first parent keeps the
/// commit's lane. Each extra parent either forks into a lane that already
/// expects that sha, or opens the leftmost free lane with a new color.
#[allow(dead_code)]
pub fn layout(commits: &[(String, Vec<String>)]) -> Vec<GraphRow> {
    let mut active: Vec<Option<(String, u16)>> = Vec::new();
    let mut next_color: u16 = 0;
    let mut rows = Vec::with_capacity(commits.len());
    for (sha, parents) in commits {
        rows.push(layout_row(&mut active, &mut next_color, sha, parents));
        while active.last().is_some_and(Option::is_none) {
            active.pop();
        }
    }
    rows
}

/// Connector recorded while extra parents are placed.
struct Fork {
    column: usize,
    color: u16,
    /// `true` when this row opened the column for the parent.
    opened: bool,
}

fn layout_row(
    active: &mut Vec<Option<(String, u16)>>,
    next_color: &mut u16,
    sha: &str,
    parents: &[String],
) -> GraphRow {
    let matching = columns_expecting(active, sha);
    let (commit_col, color, incoming) = assign_commit_lane(active, next_color, &matching);

    let merging: Vec<usize> = matching.into_iter().skip(1).collect();
    let merge_colors: Vec<(usize, u16)> = merging
        .iter()
        .map(|&column| (column, lane_color(active, column)))
        .collect();
    let passing: Vec<(usize, u16)> = active
        .iter()
        .enumerate()
        .filter_map(|(column, slot)| {
            if column == commit_col || merging.contains(&column) {
                return None;
            }
            slot.as_ref().map(|(_, lane_color)| (column, *lane_color))
        })
        .collect();

    for &column in &merging {
        active[column] = None;
    }
    if let Some(first) = parents.first() {
        active[commit_col] = Some((first.clone(), color));
    } else {
        active[commit_col] = None;
    }

    let mut forks = Vec::new();
    for parent in parents.iter().skip(1) {
        if let Some(column) = columns_expecting(active, parent).into_iter().next() {
            forks.push(Fork {
                column,
                color: lane_color(active, column),
                opened: false,
            });
        } else {
            let fork_color = fresh_color(next_color);
            let column = open_lane(active, parent.clone(), fork_color);
            forks.push(Fork {
                column,
                color: fork_color,
                opened: true,
            });
        }
    }

    let mut lanes = Vec::new();
    if parents.is_empty() {
        if incoming {
            lanes.push(glyph(commit_col, color, LaneKind::End));
        }
    } else {
        lanes.push(glyph(commit_col, color, LaneKind::Start));
    }
    for (column, merge_color) in merge_colors {
        lanes.push(glyph(column, merge_color, LaneKind::MergeIn));
    }
    for (column, pass_color) in passing {
        lanes.push(glyph(column, pass_color, LaneKind::Pass));
    }
    for fork in forks {
        if fork.opened {
            lanes.push(glyph(fork.column, fork.color, LaneKind::Start));
        }
        lanes.push(glyph(fork.column, fork.color, LaneKind::ForkOut));
    }

    lanes.sort_by_key(|lane| (lane.column, lane.kind as u8));
    GraphRow {
        lane: column_index(commit_col),
        lanes,
    }
}

fn assign_commit_lane(
    active: &mut Vec<Option<(String, u16)>>,
    next_color: &mut u16,
    matching: &[usize],
) -> (usize, u16, bool) {
    if let Some(&column) = matching.first() {
        return (column, lane_color(active, column), true);
    }
    let color = fresh_color(next_color);
    if let Some(column) = active.iter().position(Option::is_none) {
        return (column, color, false);
    }
    active.push(None);
    (active.len() - 1, color, false)
}

fn open_lane(active: &mut Vec<Option<(String, u16)>>, sha: String, color: u16) -> usize {
    if let Some(column) = active.iter().position(Option::is_none) {
        active[column] = Some((sha, color));
        return column;
    }
    active.push(Some((sha, color)));
    active.len() - 1
}

fn columns_expecting(active: &[Option<(String, u16)>], sha: &str) -> Vec<usize> {
    active
        .iter()
        .enumerate()
        .filter_map(|(column, slot)| {
            slot.as_ref()
                .filter(|(expected, _)| expected == sha)
                .map(|_| column)
        })
        .collect()
}

fn lane_color(active: &[Option<(String, u16)>], column: usize) -> u16 {
    active[column]
        .as_ref()
        .map(|(_, color)| *color)
        .expect("active lane")
}

fn fresh_color(next_color: &mut u16) -> u16 {
    let color = *next_color;
    *next_color = next_color.wrapping_add(1);
    color
}

fn glyph(column: usize, color: u16, kind: LaneKind) -> GraphLane {
    GraphLane {
        column: column_index(column),
        color,
        kind,
    }
}

fn column_index(column: usize) -> u16 {
    u16::try_from(column).expect("lane column fits in u16")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn history(rows: &[(&str, &[&str])]) -> Vec<(String, Vec<String>)> {
        rows.iter()
            .map(|(sha, parents)| {
                (
                    (*sha).to_string(),
                    parents.iter().copied().map(str::to_string).collect(),
                )
            })
            .collect()
    }

    fn stroke(column: u16, color: u16, kind: LaneKind) -> GraphLane {
        GraphLane {
            column,
            color,
            kind,
        }
    }

    #[test]
    fn linear_history_stays_on_lane_zero() {
        let rows = layout(&history(&[("c2", &["c1"]), ("c1", &["c0"]), ("c0", &[])]));
        assert_eq!(
            rows,
            vec![
                GraphRow {
                    lane: 0,
                    lanes: vec![stroke(0, 0, LaneKind::Start)],
                },
                GraphRow {
                    lane: 0,
                    lanes: vec![stroke(0, 0, LaneKind::Start)],
                },
                GraphRow {
                    lane: 0,
                    lanes: vec![stroke(0, 0, LaneKind::End)],
                },
            ]
        );
    }

    #[test]
    fn branch_and_merge_rejoin_at_the_common_ancestor() {
        // M merges A and B; both parents continue to C.
        let rows = layout(&history(&[
            ("m", &["a", "b"]),
            ("a", &["c"]),
            ("b", &["c"]),
            ("c", &[]),
        ]));
        assert_eq!(rows[0].lane, 0);
        assert_eq!(
            rows[0].lanes,
            vec![
                stroke(0, 0, LaneKind::Start),
                stroke(1, 1, LaneKind::Start),
                stroke(1, 1, LaneKind::ForkOut),
            ]
        );
        assert_eq!(rows[1].lane, 0);
        assert_eq!(
            rows[1].lanes,
            vec![stroke(0, 0, LaneKind::Start), stroke(1, 1, LaneKind::Pass),]
        );
        assert_eq!(rows[2].lane, 1);
        assert_eq!(
            rows[2].lanes,
            vec![stroke(0, 0, LaneKind::Pass), stroke(1, 1, LaneKind::Start),]
        );
        assert_eq!(rows[3].lane, 0);
        assert_eq!(
            rows[3].lanes,
            vec![stroke(0, 0, LaneKind::End), stroke(1, 1, LaneKind::MergeIn),]
        );
    }

    #[test]
    fn octopus_merge_opens_a_lane_per_extra_parent() {
        let rows = layout(&history(&[
            ("m", &["a", "b", "c"]),
            ("a", &[]),
            ("b", &[]),
            ("c", &[]),
        ]));
        assert_eq!(rows[0].lane, 0);
        assert_eq!(
            rows[0].lanes,
            vec![
                stroke(0, 0, LaneKind::Start),
                stroke(1, 1, LaneKind::Start),
                stroke(1, 1, LaneKind::ForkOut),
                stroke(2, 2, LaneKind::Start),
                stroke(2, 2, LaneKind::ForkOut),
            ]
        );
        assert_eq!(
            rows[1].lanes,
            vec![
                stroke(0, 0, LaneKind::End),
                stroke(1, 1, LaneKind::Pass),
                stroke(2, 2, LaneKind::Pass),
            ]
        );
        assert_eq!(rows[2].lane, 1);
        assert_eq!(
            rows[2].lanes,
            vec![stroke(1, 1, LaneKind::End), stroke(2, 2, LaneKind::Pass)]
        );
        assert_eq!(rows[3].lane, 2);
        assert_eq!(rows[3].lanes, vec![stroke(2, 2, LaneKind::End)]);
    }

    #[test]
    fn two_lanes_expecting_the_same_parent_merge_in() {
        // After A and B, lanes 0 and 1 both expect C. D's lane stays live.
        let rows = layout(&history(&[
            ("m", &["a", "b", "d"]),
            ("a", &["c"]),
            ("b", &["c"]),
            ("d", &["e"]),
            ("c", &[]),
            ("e", &[]),
        ]));
        let merged = &rows[4];
        assert_eq!(merged.lane, 0);
        assert_eq!(
            merged.lanes,
            vec![
                stroke(0, 0, LaneKind::End),
                stroke(1, 1, LaneKind::MergeIn),
                stroke(2, 2, LaneKind::Pass),
            ]
        );
        assert_eq!(rows[5].lane, 2);
        assert_eq!(rows[5].lanes, vec![stroke(2, 2, LaneKind::End)]);
    }
}
