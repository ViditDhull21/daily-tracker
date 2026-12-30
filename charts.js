const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "UTC" });
const mint = "#60e4b4";

export function percentage({ percent_sum, assigned }) {
  return assigned ? `${Number((percent_sum / assigned).toFixed(1))}%` : "N/A";
}

export function clearCharts() {
  for (const id of ["bar-chart", "line-chart"]) {
    Chart.getChart(id)?.destroy();
  }
}

function options(days, stacked) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: "#080d11",
        titleColor: "#eff4f6",
        padding: 12,
        displayColors: false,
        callbacks: {
          title: items => fullDate.format(new Date(days[items[0].dataIndex].day)),
          label: () => null,
          afterBody: items => {
            const point = days[items[0].dataIndex];
            if (point.rest) return "Rest day · not counted";
            if (!point.assigned) return "No tasks assigned";
            const label = stacked ? "tasks fully completed" : "assigned days fully completed";
            return `${point.done} of ${point.assigned} ${label}  ·  ${percentage(point)} progress`;
          },
        },
      },
    },
    scales: {
      x: {
        stacked, offset: true, grid: { display: false }, border: { display: false },
        ticks: { maxRotation: 0, maxTicksLimit: innerWidth < 620 ? 4 : 10, color: "#a5afbb", padding: 8 },
      },
      y: {
        stacked, beginAtZero: true, max: stacked ? undefined : 100,
        border: { display: false }, grid: { color: "#293038" },
        ticks: {
          precision: 0, maxTicksLimit: 6, color: "#a5afbb", padding: 8,
          callback: value => stacked ? value : `${value}%`,
        },
      },
    },
  };
}

export function drawDaily(days) {
  Chart.defaults.font.family = '"DM Sans", "Segoe UI", sans-serif';
  const bars = { maxBarThickness: 42, borderRadius: 4, borderSkipped: "middle" };
  new Chart("bar-chart", {
    type: "bar",
    data: {
      labels: days.map(d => shortDate.format(new Date(d.day))),
      datasets: [
        { ...bars, label: "Progress", data: days.map(d => d.percent_sum / 100), backgroundColor: mint },
        { ...bars, label: "Remaining", data: days.map(d => (d.assigned * 100 - d.percent_sum) / 100), backgroundColor: "#48535f" },
      ],
    },
    options: options(days, true),
  });
}

export function drawConsistency(points) {
  Chart.getChart("line-chart")?.destroy();
  const canvas = document.getElementById("line-chart");
  const fill = canvas.getContext("2d").createLinearGradient(0, 0, 0, canvas.parentElement.clientHeight);
  fill.addColorStop(0, "#60e4b438");
  fill.addColorStop(1, "#60e4b400");
  new Chart(canvas, {
    type: "line",
    data: {
      labels: points.map(p => shortDate.format(new Date(p.day))),
      datasets: [{
        label: "Consistency", data: points.map(p => p.percent_sum / p.assigned),
        borderColor: mint, borderWidth: 2.5, pointBackgroundColor: mint,
        pointRadius: points.length > 45 ? 0 : 3.5, pointHoverRadius: 5,
        fill: true, backgroundColor: fill, clip: 6,
      }],
    },
    options: options(points, false),
  });
}
