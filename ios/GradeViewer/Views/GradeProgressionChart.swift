import SwiftUI
import Charts
import GradeCore

struct GradeProgressionChart: View {
    let course: Course
    let workspace: [Course]

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selectedIndex: Int?
    @State private var hapticCounter = 0

    private var basis: Course {
        overall(course, all: workspace)
    }

    private var basisDescriptor: TermDescriptor {
        descriptor(basis)
    }

    private var curvePoints: [GraphPoint] {
        gradeCurve(recentProgression(course, all: workspace)).points
    }

    private var yBounds: ClosedRange<Double> {
        let values = curvePoints.map(\.percent)
        guard let low = values.min(), let high = values.max() else { return 0...100 }
        let span = max(2.0, high - low)
        let pad = max(1.0, span * 0.14)
        return max(0, low - pad)...(high + pad)
    }

    private var selectedPoint: GraphPoint? {
        guard let idx = selectedIndex, idx >= 0 && idx < curvePoints.count else { return nil }
        return curvePoints[idx]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Grade Progression")
                    .font(.headline)
                    .foregroundStyle(GVColors.ink)
                Spacer()
                Text(basisDescriptor.kind == .semester ? "\(basisDescriptor.label) overall" : basisDescriptor.label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(GVColors.muted)
            }

            if curvePoints.isEmpty {
                Text("No grade history in the last 60 days.")
                    .font(.subheadline)
                    .foregroundStyle(GVColors.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 12)
            } else {
                ZStack(alignment: .topLeading) {
                    chartCanvas

                    if let point = selectedPoint {
                        tooltipCallout(for: point)
                            .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    }
                }
                .sensoryFeedback(.selection, trigger: hapticCounter)
            }
        }
        .gvCard(padding: 16)
    }

    private var chartCanvas: some View {
        let indexed = Array(curvePoints.enumerated())
        return Chart {
            ForEach(indexed, id: \.element.id) { index, point in
                AreaMark(
                    x: .value("Event", index),
                    yStart: .value("Baseline", yBounds.lowerBound),
                    yEnd: .value("Grade", point.percent)
                )
                .interpolationMethod(.catmullRom)
                .foregroundStyle(
                    LinearGradient(
                        colors: [GVColors.grade.opacity(0.22), GVColors.grade.opacity(0.0)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )

                LineMark(
                    x: .value("Event", index),
                    y: .value("Grade", point.percent)
                )
                .interpolationMethod(.catmullRom)
                .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                .foregroundStyle(GVColors.chartStroke)
            }

            if let idx = selectedIndex, let point = selectedPoint {
                RuleMark(x: .value("Selected", idx))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .foregroundStyle(GVColors.lineStrong)

                PointMark(
                    x: .value("Selected", idx),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(80)
                .foregroundStyle(GVColors.surface)

                PointMark(
                    x: .value("Selected", idx),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(44)
                .foregroundStyle(GVColors.chartStroke)
            }
        }
        .chartXScale(domain: 0...max(1, curvePoints.count - 1))
        .chartYScale(domain: yBounds)
        .chartXAxis(.hidden)
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.75, dash: [3, 5]))
                    .foregroundStyle(GVColors.line)
                AxisValueLabel {
                    if let v = value.as(Double.self) {
                        Text("\(Int(v.rounded()))%")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(GVColors.muted)
                    }
                }
            }
        }
        .frame(height: 156)
        .chartOverlay { proxy in
            GeometryReader { geo in
                Rectangle()
                    .fill(.clear)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { value in
                                guard let plotFrame = proxy.plotFrame else { return }
                                let frame = geo[plotFrame]
                                let xPos = value.location.x - frame.origin.x
                                let fraction = max(0, min(1, xPos / max(1, frame.width)))
                                let nextIndex = Int((fraction * Double(max(0, curvePoints.count - 1))).rounded())
                                if nextIndex != selectedIndex {
                                    selectedIndex = nextIndex
                                    hapticCounter += 1
                                }
                            }
                            .onEnded { _ in
                                if reduceMotion {
                                    selectedIndex = nil
                                } else {
                                    withAnimation(.easeOut(duration: 0.16)) {
                                        selectedIndex = nil
                                    }
                                }
                            }
                    )
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Grade progression chart")
        .accessibilityValue(accessibilitySummary)
        .accessibilityAdjustableAction { direction in
            guard !curvePoints.isEmpty else { return }
            let current = selectedIndex ?? (curvePoints.count - 1)
            switch direction {
            case .increment:
                selectedIndex = min(curvePoints.count - 1, current + 1)
            case .decrement:
                selectedIndex = max(0, current - 1)
            @unknown default:
                break
            }
        }
    }

    // Strictly shows grade + date ONLY per GradeViewer invariant.
    private func tooltipCallout(for point: GraphPoint) -> some View {
        HStack(spacing: 8) {
            Text(String(format: "%.2f%%", point.percent))
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(GVColors.ink)
            Text(Date(timeIntervalSince1970: point.date / 1000.0).formatted(date: .abbreviated, time: .omitted))
                .font(.caption)
                .foregroundStyle(GVColors.muted)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(GVColors.surface, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(GVColors.lineStrong, lineWidth: 1)
        )
        .shadow(color: Color.black.opacity(0.08), radius: 6, y: 2)
    }

    private var accessibilitySummary: String {
        if let point = selectedPoint {
            let dateStr = Date(timeIntervalSince1970: point.date / 1000.0).formatted(date: .abbreviated, time: .omitted)
            return "\(String(format: "%.2f%%", point.percent)) on \(dateStr)"
        }
        guard let first = curvePoints.first, let last = curvePoints.last else {
            return "No recent history"
        }
        let latestDate = Date(timeIntervalSince1970: last.date / 1000.0).formatted(date: .abbreviated, time: .omitted)
        if curvePoints.count == 1 {
            return "\(String(format: "%.2f%%", last.percent)) on \(latestDate)"
        }
        return "\(curvePoints.count) points, from \(String(format: "%.2f%%", first.percent)) to \(String(format: "%.2f%%", last.percent)) on \(latestDate)"
    }
}
