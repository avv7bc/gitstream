use super::types::{CommitInfo, GraphLine};

const COLORS: u32 = 6;

/// Назначает каждому коммиту колонку (`column`) и набор линий (`lines`)
/// для отрисовки lane-графа. Коммиты ожидаются в порядке `git log`
/// (новейшие первыми, топологически согласовано).
pub fn assign_lanes(commits: &mut [CommitInfo]) {
    extend_lanes(commits, &mut Vec::new());
}

pub(super) fn extend_lanes(commits: &mut [CommitInfo], lanes: &mut Vec<Option<String>>) {
    for row in commits {
        row.lines.clear();
        row.column = advance_lanes(
            lanes,
            &row.oid,
            row.parents.iter().map(String::as_str),
            Some(&mut row.lines),
        );
    }
}

// При восстановлении далёкой позиции нужны только переходы между колонками.
// Линии рисуем тем же алгоритмом, когда страница попадает в видимое окно.
pub(super) fn advance_lanes<'a>(
    lanes: &mut Vec<Option<String>>,
    oid: &str,
    mut parents: impl Iterator<Item = &'a str>,
    mut lines: Option<&mut Vec<GraphLine>>,
) -> u32 {
    let mut draw = |from: usize, to: usize, color: usize, style: &str| {
        if let Some(lines) = lines.as_mut() {
            lines.push(GraphLine {
                from_column: from as u32,
                to_column: to as u32,
                color: color as u32 % COLORS,
                style: style.to_owned(),
            });
        }
    };
    let active = lanes.iter().position(|lane| lane.as_deref() == Some(oid));
    let col = active
        .or_else(|| lanes.iter().position(Option::is_none))
        .unwrap_or_else(|| {
            lanes.push(None);
            lanes.len() - 1
        });
    for (i, lane) in lanes.iter_mut().enumerate() {
        if i != col && lane.as_deref() == Some(oid) {
            draw(
                i,
                col,
                i,
                if i > col { "merge-left" } else { "merge-right" },
            );
            *lane = None;
        }
    }
    for (i, lane) in lanes.iter().enumerate() {
        if i != col && lane.is_some() {
            draw(i, i, i, "straight");
        }
    }
    draw(
        col,
        col,
        col,
        if active.is_some() { "straight" } else { "tip" },
    );
    lanes[col] = parents.next().map(str::to_owned);
    for parent in parents {
        let j = lanes
            .iter()
            .position(|lane| lane.as_deref() == Some(parent))
            .or_else(|| lanes.iter().position(Option::is_none))
            .unwrap_or_else(|| {
                lanes.push(None);
                lanes.len() - 1
            });
        if j != col {
            lanes[j] = Some(parent.to_owned());
            draw(col, j, j, "fork");
        }
    }
    col as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::types::CommitInfo;

    fn c(oid: &str, parents: &[&str]) -> CommitInfo {
        CommitInfo {
            oid: oid.to_string(),
            short_oid: oid.to_string(),
            message: String::new(),
            author: String::new(),
            author_email: String::new(),
            date: String::new(),
            parents: parents.iter().map(|s| s.to_string()).collect(),
            refs: Vec::new(),
            column: 0,
            lines: Vec::new(),
            unpushed: false,
        }
    }

    #[test]
    fn linear_history_single_column() {
        let mut v = vec![c("C", &["B"]), c("B", &["A"]), c("A", &[])];
        assign_lanes(&mut v);
        assert_eq!(v[0].column, 0);
        assert_eq!(v[1].column, 0);
        assert_eq!(v[2].column, 0);
        // Самый верхний коммит — tip (его lane появляется здесь), остальные —
        // straight (lane тянется сверху).
        assert!(v[0]
            .lines
            .iter()
            .any(|l| l.style == "tip" && l.from_column == 0 && l.to_column == 0));
        for row in &v[1..] {
            assert!(row
                .lines
                .iter()
                .any(|l| l.style == "straight" && l.from_column == 0 && l.to_column == 0));
        }
    }

    #[test]
    fn branch_and_merge() {
        // M — мерж (parents P1, P2); P1, P2 → Base
        let mut v = vec![
            c("M", &["P1", "P2"]),
            c("P1", &["Base"]),
            c("P2", &["Base"]),
            c("Base", &[]),
        ];
        assign_lanes(&mut v);
        assert_eq!(v[0].column, 0); // M
        assert!(v[0]
            .lines
            .iter()
            .any(|l| l.style == "fork" && l.from_column == 0 && l.to_column == 1));
        assert_eq!(v[2].column, 1); // P2 на lane 1
        assert_eq!(v[3].column, 0); // Base
        assert!(v[3]
            .lines
            .iter()
            .any(|l| l.style == "merge-left" && l.from_column == 1 && l.to_column == 0));
    }

    #[test]
    fn merges_share_a_parent_lane_across_pages() {
        let mut newer = vec![c("M2", &["B", "Shared"]), c("B", &["Root"])];
        let mut older = vec![
            c("M1", &["A", "Shared", "Third"]),
            c("A", &["Root"]),
            c("Shared", &["Root"]),
            c("Third", &["Root"]),
            c("Root", &[]),
        ];
        let mut lanes = Vec::new();
        extend_lanes(&mut newer, &mut lanes);
        extend_lanes(&mut older, &mut lanes);

        assert_eq!(
            older[2].column,
            newer[0]
                .lines
                .iter()
                .find(|line| line.style == "fork")
                .unwrap()
                .to_column
        );
        let outgoing: Vec<_> = older[0]
            .lines
            .iter()
            .filter(|line| line.style == "fork")
            .map(|line| (line.from_column, line.to_column))
            .collect();
        assert_eq!(
            outgoing,
            vec![
                (older[0].column, older[2].column),
                (older[0].column, older[3].column),
            ]
        );
    }

    #[test]
    fn root_commit_no_fork() {
        let mut v = vec![c("R", &[])];
        assign_lanes(&mut v);
        assert_eq!(v[0].column, 0);
        assert!(!v[0].lines.iter().any(|l| l.style == "fork"));
        // Единственный коммит — он же tip, lane не тянется сверху.
        assert!(v[0]
            .lines
            .iter()
            .any(|l| l.style == "tip" && l.from_column == 0));
    }

    #[test]
    fn unreferenced_tip_gets_new_lane() {
        // A держит lane0 занятым (родитель B), затем независимый C → lane1
        let mut v = vec![c("A", &["B"]), c("C", &["D"]), c("B", &[]), c("D", &[])];
        assign_lanes(&mut v);
        assert_eq!(v[0].column, 0); // A
        assert_eq!(v[1].column, 1); // C — lane0 занят B

        // C появляется в lane1 впервые → его вертикаль — tip (только нижняя
        // половина), иначе во фронте получим «палку» из dot вверх в воздух.
        let c_own_line = v[1]
            .lines
            .iter()
            .find(|l| l.from_column == 1 && l.to_column == 1)
            .expect("у C должна быть собственная вертикаль");
        assert_eq!(c_own_line.style, "tip");

        // A — самый первый коммит, его lane тоже tip.
        let a_own_line = v[0]
            .lines
            .iter()
            .find(|l| l.from_column == 0 && l.to_column == 0)
            .expect("у A должна быть собственная вертикаль");
        assert_eq!(a_own_line.style, "tip");

        // B берёт lane0 как продолжение A → straight, не tip.
        let b_own_line = v[2]
            .lines
            .iter()
            .find(|l| l.from_column == 0 && l.to_column == 0)
            .expect("у B должна быть собственная вертикаль");
        assert_eq!(b_own_line.style, "straight");
    }
}
