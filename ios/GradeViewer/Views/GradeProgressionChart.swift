import SwiftUI
import Charts
import GradeCore

struct GradeProgressionChart: View {
    let course: Course
    let workspace: [Course]

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var selectedPointID: String?
    @State private var selectedFraction: Double = 1.0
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

    private var observedPoints: [GraphPoint] {
        curvePoints.filter { !$0.calculated }
    }

    private var calculatedPoints: [GraphPoint] {
        curvePoints.filter(\.calculated)
    }

    private var hasValidDates: Bool {
        !curvePoints.isEmpty && curvePoints.allSatisfy { $0.date.isFinite && $0.date > 0 }
    }

    private var dateDomain: ClosedRange<Date> {
        let dates = curvePoints.map(pointDate)
        guard let minDate = dates.min(), let maxDate = dates.max() else {
            let now = Date()
            return now.addingTimeInterval(-43_200)...now.addingTimeInterval(43_200)
        }
        let span = maxDate.timeIntervalSince(minDate)
        if span <= 0 {
            return minDate.addingTimeInterval(-43_200)...maxDate.addingTimeInterval(43_200)
        }
        let pad = max(3_600, span * 0.04)
        return minDate.addingTimeInterval(-pad)...maxDate.addingTimeInterval(pad)
    }

    private var yBounds: ClosedRange<Double> {
        let values = curvePoints.map(\.percent)
        guard let low = values.min(), let high = values.max() else { return 0...100 }
        let span = max(2.0, high - low)
        let pad = max(1.0, span * 0.14)
        return max(0, low - pad)...(high + pad)
    }

    private var selectedPoint: GraphPoint? {
        guard let id = selectedPointID else { return nil }
        return curvePoints.first(where: { $0.id == id })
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
                ZStack(alignment: selectedFraction < 0.5 ? .topTrailing : .topLeading) {
                    chartCanvas

                    if let point = selectedPoint {
                        tooltipCallout(for: point)
                            .padding(.top, 2)
                            .padding(.horizontal, 4)
                            .transition(.opacity.combined(with: .scale(scale: 0.96)))
                    }
                }
                .sensoryFeedback(.selection, trigger: hapticCounter)

                if !calculatedPoints.isEmpty {
                    seriesLegend
                }
            }
        }
        .gvCard(padding: 16)
        .onChange(of: course.id) { _, _ in
            selectedPointID = nil
            selectedFraction = 1.0
        }
    }

    private var seriesLegend: some View {
        HStack(spacing: 14) {
            HStack(spacing: 5) {
                Circle()
                    .fill(GVColors.chartStroke)
                    .frame(width: 7, height: 7)
                Text("Recorded")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(GVColors.muted)
            }
            HStack(spacing: 5) {
                Circle()
                    .fill(GVColors.surface)
                    .overlay(Circle().strokeBorder(GVColors.muted, lineWidth: 1.5))
                    .frame(width: 7, height: 7)
                Text("Calculated")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(GVColors.muted)
            }
            Spacer()
        }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private var chartCanvas: some View {
        if hasValidDates {
            dateChartCanvas
        } else {
            indexChartCanvas
        }
    }

    private var dateChartCanvas: some View {
        Chart {
            if observedPoints.count >= 2 {
                ForEach(observedPoints) { point in
                    AreaMark(
                        x: .value("Date", pointDate(point)),
                        yStart: .value("Baseline", yBounds.lowerBound),
                        yEnd: .value("Grade", point.percent),
                        series: .value("Series", "Observed")
                    )
                    .interpolationMethod(.linear)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [GVColors.grade.opacity(0.20), GVColors.grade.opacity(0.0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                }
            }

            if observedPoints.count >= 2 {
                ForEach(observedPoints) { point in
                    LineMark(
                        x: .value("Date", pointDate(point)),
                        y: .value("Grade", point.percent),
                        series: .value("Series", "Observed")
                    )
                    .interpolationMethod(.linear)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(GVColors.chartStroke)
                }
            }

            ForEach(observedPoints) { point in
                PointMark(
                    x: .value("Date", pointDate(point)),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(observedPoints.count == 1 ? 64 : 26)
                .foregroundStyle(GVColors.chartStroke)
            }

            if calculatedPoints.count >= 2 {
                ForEach(calculatedPoints) { point in
                    LineMark(
                        x: .value("Date", pointDate(point)),
                        y: .value("Grade", point.percent),
                        series: .value("Series", "Calculated")
                    )
                    .interpolationMethod(.linear)
                    .lineStyle(StrokeStyle(lineWidth: 1.75, lineCap: .round, lineJoin: .round, dash: [5, 4]))
                    .foregroundStyle(GVColors.muted)
                }
            }

            ForEach(calculatedPoints) { point in
                PointMark(
                    x: .value("Date", pointDate(point)),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(calculatedPoints.count == 1 ? 64 : 40)
                .foregroundStyle(GVColors.muted)

                PointMark(
                    x: .value("Date", pointDate(point)),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(calculatedPoints.count == 1 ? 30 : 18)
                .foregroundStyle(GVColors.surface)
            }

            if let point = selectedPoint {
                RuleMark(x: .value("Selected", pointDate(point)))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .foregroundStyle(GVColors.lineStrong)

                PointMark(
                    x: .value("Selected", pointDate(point)),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(92)
                .foregroundStyle(GVColors.surface)

                PointMark(
                    x: .value("Selected", pointDate(point)),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(52)
                .foregroundStyle(point.calculated ? GVColors.muted : GVColors.chartStroke)
            }
        }
        .chartXScale(domain: dateDomain)
        .chartYScale(domain: yBounds)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 3)) { value in
                AxisValueLabel {
                    if let d = value.as(Date.self) {
                        Text(d.formatted(.dateTime.month(.abbreviated).day()))
                            .font(.caption2)
                            .foregroundStyle(GVColors.muted)
                    }
                }
            }
        }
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
        .frame(height: 164)
        .chartOverlay { proxy in
            GeometryReader { geo in
                Rectangle()
                    .fill(.clear)
                    .contentShape(Rectangle())
                    .onTapGesture { location in
                        if selectedPointID != nil {
                            clearSelection()
                            return
                        }
                        selectDatePoint(at: location.x, proxy: proxy, geo: geo)
                    }
                    .gesture(
                        DragGesture(minimumDistance: 12)
                            .onChanged { value in
                                guard abs(value.translation.width) >= abs(value.translation.height) else { return }
                                selectDatePoint(at: value.location.x, proxy: proxy, geo: geo)
                            }
                    )
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Grade progression chart")
        .accessibilityHint("Swipe up or down to inspect grades over time")
        .accessibilityValue(accessibilitySummary)
        .accessibilityAdjustableAction(adjustSelection)
    }

    private var indexChartCanvas: some View {
        let indexed = Array(curvePoints.enumerated())
        let observed = indexed.filter { !$0.element.calculated }
        let calculated = indexed.filter { $0.element.calculated }
        return Chart {
            if observed.count >= 2 {
                ForEach(observed, id: \.element.id) { index, point in
                    AreaMark(
                        x: .value("Event", index),
                        yStart: .value("Baseline", yBounds.lowerBound),
                        yEnd: .value("Grade", point.percent),
                        series: .value("Series", "Observed")
                    )
                    .interpolationMethod(.linear)
                    .foregroundStyle(
                        LinearGradient(
                            colors: [GVColors.grade.opacity(0.20), GVColors.grade.opacity(0.0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("Event", index),
                        y: .value("Grade", point.percent),
                        series: .value("Series", "Observed")
                    )
                    .interpolationMethod(.linear)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(GVColors.chartStroke)
                }
            }

            ForEach(observed, id: \.element.id) { index, point in
                PointMark(
                    x: .value("Event", index),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(observed.count == 1 ? 64 : 26)
                .foregroundStyle(GVColors.chartStroke)
            }

            if calculated.count >= 2 {
                ForEach(calculated, id: \.element.id) { index, point in
                    LineMark(
                        x: .value("Event", index),
                        y: .value("Grade", point.percent),
                        series: .value("Series", "Calculated")
                    )
                    .interpolationMethod(.linear)
                    .lineStyle(StrokeStyle(lineWidth: 1.75, lineCap: .round, lineJoin: .round, dash: [5, 4]))
                    .foregroundStyle(GVColors.muted)
                }
            }

            ForEach(calculated, id: \.element.id) { index, point in
                PointMark(
                    x: .value("Event", index),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(calculated.count == 1 ? 64 : 40)
                .foregroundStyle(GVColors.muted)

                PointMark(
                    x: .value("Event", index),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(calculated.count == 1 ? 30 : 18)
                .foregroundStyle(GVColors.surface)
            }

            if let idx = indexed.first(where: { $0.element.id == selectedPointID })?.offset,
               let point = selectedPoint {
                RuleMark(x: .value("Selected", idx))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .foregroundStyle(GVColors.lineStrong)

                PointMark(
                    x: .value("Selected", idx),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(92)
                .foregroundStyle(GVColors.surface)

                PointMark(
                    x: .value("Selected", idx),
                    y: .value("Grade", point.percent)
                )
                .symbolSize(52)
                .foregroundStyle(point.calculated ? GVColors.muted : GVColors.chartStroke)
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
                    .onTapGesture { location in
                        if selectedPointID != nil {
                            clearSelection()
                            return
                        }
                        selectIndexPoint(at: location.x, proxy: proxy, geo: geo)
                    }
                    .gesture(
                        DragGesture(minimumDistance: 12)
                            .onChanged { value in
                                guard abs(value.translation.width) >= abs(value.translation.height) else { return }
                                selectIndexPoint(at: value.location.x, proxy: proxy, geo: geo)
                            }
                    )
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Grade progression chart")
        .accessibilityHint("Swipe up or down to inspect grades over time")
        .accessibilityValue(accessibilitySummary)
        .accessibilityAdjustableAction(adjustSelection)
    }

    private func selectDatePoint(at x: CGFloat, proxy: ChartProxy, geo: GeometryProxy) {
        guard let plotFrame = proxy.plotFrame else { return }
        let frame = geo[plotFrame]
        let xPos = x - frame.origin.x
        let fraction = max(0, min(1, xPos / max(1, frame.width)))
        let nextPoint: GraphPoint?
        if let scrubDate = proxy.value(atX: xPos, as: Date.self) {
            nextPoint = curvePoints.min {
                abs(pointDate($0).timeIntervalSince(scrubDate)) <
                    abs(pointDate($1).timeIntervalSince(scrubDate))
            }
        } else {
            let idx = Int((fraction * Double(max(0, curvePoints.count - 1))).rounded())
            nextPoint = curvePoints[idx]
        }
        if let nextPoint {
            selectedFraction = fraction
            if nextPoint.id != selectedPointID {
                selectedPointID = nextPoint.id
                hapticCounter += 1
            }
        }
    }

    private func selectIndexPoint(at x: CGFloat, proxy: ChartProxy, geo: GeometryProxy) {
        guard let plotFrame = proxy.plotFrame else { return }
        let frame = geo[plotFrame]
        let xPos = x - frame.origin.x
        let fraction = max(0, min(1, xPos / max(1, frame.width)))
        let nextIndex = Int((fraction * Double(max(0, curvePoints.count - 1))).rounded())
        let nextPoint = curvePoints[nextIndex]
        selectedFraction = fraction
        if nextPoint.id != selectedPointID {
            selectedPointID = nextPoint.id
            hapticCounter += 1
        }
    }

    private func clearSelection() {
        if reduceMotion {
            selectedPointID = nil
        } else {
            withGradeViewerAnimation(.easeOut(duration: 0.16)) {
                selectedPointID = nil
            }
        }
    }

    private func adjustSelection(_ direction: AccessibilityAdjustmentDirection) {
        guard !curvePoints.isEmpty else { return }
        let currentIndex = curvePoints.firstIndex(where: { $0.id == selectedPointID }) ?? (curvePoints.count - 1)
        let nextIndex: Int
        switch direction {
        case .increment:
            nextIndex = min(curvePoints.count - 1, currentIndex + 1)
        case .decrement:
            nextIndex = max(0, currentIndex - 1)
        @unknown default:
            return
        }
        selectedPointID = curvePoints[nextIndex].id
        selectedFraction = curvePoints.count > 1 ? Double(nextIndex) / Double(curvePoints.count - 1) : 0.5
    }

    private func pointDate(_ point: GraphPoint) -> Date {
        Date(timeIntervalSince1970: point.date / 1000.0)
    }

    private func formattedPointDate(_ point: GraphPoint) -> String? {
        guard point.date.isFinite && point.date > 0 else { return nil }
        return pointDate(point).formatted(date: .abbreviated, time: .omitted)
    }

    // Strictly shows grade + date ONLY per GradeViewer invariant.
    private func tooltipCallout(for point: GraphPoint) -> some View {
        HStack(spacing: 8) {
            Text(String(format: "%.2f%%", point.percent))
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(GVColors.ink)
            if let dateStr = formattedPointDate(point) {
                Text(dateStr)
                    .font(.caption)
                    .foregroundStyle(GVColors.muted)
            }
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
            let kind = point.calculated ? "Calculated" : "Recorded"
            if let dateStr = formattedPointDate(point) {
                return "\(kind) \(String(format: "%.2f%%", point.percent)) on \(dateStr)"
            }
            return "\(kind) \(String(format: "%.2f%%", point.percent))"
        }
        guard let first = curvePoints.first, let last = curvePoints.last else {
            return "No recent history"
        }
        let latestDate = formattedPointDate(last).map { " on \($0)" } ?? ""
        if curvePoints.count == 1 {
            return "\(String(format: "%.2f%%", last.percent))\(latestDate)"
        }
        return "\(curvePoints.count) points, from \(String(format: "%.2f%%", first.percent)) to \(String(format: "%.2f%%", last.percent))\(latestDate)"
    }
}
