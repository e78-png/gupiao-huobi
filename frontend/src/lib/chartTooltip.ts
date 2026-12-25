/**
 * ECharts 滑鼠提示框的共用設定；實際視覺樣式在 index.css 的 .echarts-tooltip，
 * 用 CSS class 才能跟著深色／高對比／淺色主題切換。
 */
export const CHART_TOOLTIP = {
  className: "echarts-tooltip",
  confine: true,
  transitionDuration: 0.12,
  backgroundColor: "var(--color-ink-900)",
  borderColor: "var(--color-line-strong)",
  borderWidth: 1,
  borderRadius: 8,
  padding: [7, 10],
  textStyle: {
    color: "var(--color-fg)",
    fontSize: 14,
    lineHeight: 21,
  },
};
