# Health-Intel datasets

The study dataset covers January 2023 through November 2026 for seven pilot barangays and ten disease categories.

| Current study CSV | Monthly rows | Cases |
| --- | ---: | ---: |
| [Combined historical cases](combined_historical_cases.csv) | 3,290 | 6,450 |
| [Synthetic Group B](synthetic_group_b.csv) | 3,290 | 3,304 |

October 2026 adds 70 rows and 132 generated cases. November 2026 adds 70 rows and 118 generated cases. The same generated cases are represented in Group B and in the combined totals. The [original ITR CSV](itr_historical_cases_7_barangays.csv) is preserved.

[Scenarios](scenarios/) retains earlier study versions, generation rules, and verification records. The server's [frozen 45-month CSV](../server/data/seasonal-sarima-6200/SYNTHETIC_monthly.csv) remains the source for historical PDF reports through September 2026. Mun. Analytics and the Heat View study mode use the current combined CSV above.
