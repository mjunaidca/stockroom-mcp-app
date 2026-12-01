# Which screen for which question

Stockroom's tools draw a screen in chats that can show one. Read this when you are unsure which tool fits a follow-up question during a review.

| The user wants to... | Call | Screen |
| --- | --- | --- |
| See the whole month, or several views at once | `show_sales_dashboard` (the layout in SKILL.md step 3) | Dashboard: headline figures, charts, tables; bars open their orders |
| See where sales are heading | `show_sales_dashboard` with `revenue_projection` (period: the last 6 months or more) | Monthly columns with the next months hatched as a projection |
| See the trend over months, or compare two months | `get_sales_summary`, `group_by: "month"` | Sales chart, monthly columns |
| Know what sold best, or which customers bought most | `get_sales_summary`, `group_by: "product"` or `"customer"` | Sales chart, ranked bars |
| See the individual orders behind a number | `list_orders` with the same `from`/`to`, plus `customer` or `product` | Orders table they can sort and page |
| Record a follow-up order after the review | `prepare_order` with what is known | Order form, pre-filled, nothing recorded until they press Record |
| Know which customers stopped ordering, or what didn't sell | `show_sales_dashboard` with `lapsed_customers` or `unsold_products` | A table on the dashboard |
| Check a sales rule (discounts, credit terms) | `search_sales_policy` | No screen: quote the passage and its source |

Notes:

- One dashboard per review is enough. Don't call `get_sales_summary` again just to redraw the same numbers.
- If the chat cannot draw screens, the same tools return the numbers as text; write them as a short table instead.
