import SwiftUI
import UIKit
import GradeCore

public enum GVColors {
    private static func dynamic(light: UInt32, dark: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255.0,
                green: CGFloat((hex >> 8) & 0xFF) / 255.0,
                blue: CGFloat(hex & 0xFF) / 255.0,
                alpha: 1.0
            )
        })
    }

    public static let background = dynamic(light: 0xF6F4EF, dark: 0x121211)
    public static let surface = dynamic(light: 0xFFFFFF, dark: 0x1D1D1B)
    public static let surfaceSubtle = dynamic(light: 0xEEEBE4, dark: 0x282825)
    public static let sidebarBackground = dynamic(light: 0xFAF8F4, dark: 0x171716)

    public static let ink = dynamic(light: 0x1B1A17, dark: 0xF3F1EC)
    public static let muted = dynamic(light: 0x67645C, dark: 0x9F9C94)

    public static let grade = dynamic(light: 0x22A849, dark: 0x49D15E)
    public static let gradeText = dynamic(light: 0x1B7335, dark: 0x6EE07A)
    public static let gradeBackground = grade.opacity(0.13)
    public static let chartStroke = dynamic(light: 0x176A42, dark: 0x49D15E)

    public static let accentBlue = dynamic(light: 0x14529B, dark: 0x8FC1FF)
    public static let accentBlueFill = dynamic(light: 0x2563EB, dark: 0x1D4ED8)
    public static let accentBlueBackground = accentBlue.opacity(0.13)

    public static let warning = dynamic(light: 0x8A4B00, dark: 0xF2B84B)
    public static let warningBackground = warning.opacity(0.14)

    public static let danger = dynamic(light: 0xAD2921, dark: 0xF58A80)
    public static let dangerBackground = danger.opacity(0.13)

    public static let line = dynamic(light: 0xE4E0D7, dark: 0x2E2E2A)
    public static let lineStrong = dynamic(light: 0xCFC9BC, dark: 0x42413B)
}

public enum GVSpacing {
    public static let xs: CGFloat = 6
    public static let sm: CGFloat = 10
    public static let md: CGFloat = 16
    public static let lg: CGFloat = 24
    public static let cardRadius: CGFloat = 14
    public static let pillRadius: CGFloat = 10
}

public struct GVCardModifier: ViewModifier {
    var padding: CGFloat = 16

    public func body(content: Content) -> some View {
        content
            .padding(padding)
            .background(GVColors.surface, in: RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: GVSpacing.cardRadius, style: .continuous)
                    .strokeBorder(GVColors.line, lineWidth: 1)
            )
    }
}

public extension View {
    func gvCard(padding: CGFloat = 16) -> some View {
        modifier(GVCardModifier(padding: padding))
    }
}

public struct GVNoticeBanner: View {
    public enum Tone {
        case info
        case success
        case warning
        case error
        case offline

        var foreground: Color {
            switch self {
            case .info: return GVColors.accentBlue
            case .success: return GVColors.gradeText
            case .warning: return GVColors.warning
            case .error: return GVColors.danger
            case .offline: return GVColors.muted
            }
        }

        var background: Color {
            switch self {
            case .info: return GVColors.accentBlueBackground
            case .success: return GVColors.gradeBackground
            case .warning: return GVColors.warningBackground
            case .error: return GVColors.dangerBackground
            case .offline: return GVColors.surfaceSubtle
            }
        }

        var iconName: String {
            switch self {
            case .info: return "info.circle.fill"
            case .success: return "checkmark.circle.fill"
            case .warning: return "clock.badge.exclamationmark"
            case .error: return "exclamationmark.triangle.fill"
            case .offline: return "wifi.slash"
            }
        }
    }

    let tone: Tone
    let message: String
    var actionTitle: String?
    var action: (() -> Void)?

    public init(
        tone: Tone,
        message: String,
        actionTitle: String? = nil,
        action: (() -> Void)? = nil
    ) {
        self.tone = tone
        self.message = message
        self.actionTitle = actionTitle
        self.action = action
    }

    public var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: tone.iconName)
                .foregroundStyle(tone.foreground)
                .font(.subheadline.weight(.semibold))
                .accessibilityHidden(true)
                .padding(.top, 1)

            VStack(alignment: .leading, spacing: 6) {
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(tone == .offline ? GVColors.ink : tone.foreground)
                    .fixedSize(horizontal: false, vertical: true)

                if let actionTitle, let action {
                    Button(actionTitle, action: action)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(GVColors.accentBlue)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(tone.background, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(tone.foreground.opacity(0.2), lineWidth: 1)
        )
        .accessibilityElement(children: action == nil ? .combine : .contain)
    }
}

public struct GVGradePill: View {
    let percent: Double?
    let letter: String?
    let order: GradeOrder
    let isWhatIf: Bool
    let compact: Bool
    let dublinDerivedLetter: String?

    public init(
        percent: Double?,
        letter: String?,
        order: GradeOrder,
        isWhatIf: Bool = false,
        compact: Bool = false,
        dublinDerivedLetter: String? = nil
    ) {
        self.percent = percent
        self.letter = letter
        self.order = order
        self.isWhatIf = isWhatIf
        self.compact = compact
        self.dublinDerivedLetter = dublinDerivedLetter
    }

    private var resolvedLetter: String? {
        if let letter, !letter.isEmpty { return letter }
        return dublinDerivedLetter
    }

    private var percentDisplay: String? {
        guard let percent, percent.isFinite else { return nil }
        return percentText(percent, digits: 2)
    }

    private var primaryText: String {
        switch order {
        case .percent:
            return percentDisplay ?? resolvedLetter ?? "—"
        case .letter:
            return resolvedLetter ?? percentDisplay ?? "—"
        }
    }

    private var secondaryText: String? {
        switch order {
        case .percent:
            return percentDisplay != nil ? resolvedLetter : nil
        case .letter:
            return resolvedLetter != nil ? percentDisplay : nil
        }
    }

    private var tintText: Color {
        if isWhatIf { return GVColors.accentBlue }
        guard percent != nil || resolvedLetter != nil else { return GVColors.muted }
        return GVColors.gradeText
    }

    private var tintBackground: Color {
        if isWhatIf { return GVColors.accentBlueBackground }
        guard percent != nil || resolvedLetter != nil else { return GVColors.surfaceSubtle }
        return GVColors.gradeBackground
    }

    public var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text(primaryText)
                .font((compact ? Font.subheadline : Font.headline).weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(tintText)

            if let secondary = secondaryText {
                Text(secondary)
                    .font(.caption.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(tintText)
            }
        }
        .padding(.horizontal, compact ? 9 : 11)
        .padding(.vertical, compact ? 5 : 6)
        .background(tintBackground, in: RoundedRectangle(cornerRadius: GVSpacing.pillRadius, style: .continuous))
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(accessibilityLabelText)
    }

    private var accessibilityLabelText: String {
        var parts: [String] = []
        if isWhatIf { parts.append("What-If grade") }
        if let percentDisplay { parts.append(percentDisplay) }
        if let resolvedLetter { parts.append(resolvedLetter) }
        return parts.isEmpty ? "No grade yet" : parts.joined(separator: ", ")
    }
}

public extension AppTheme {
    var colorScheme: ColorScheme? {
        switch self {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    var displayLabel: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }
}

public extension GradeOrder {
    var displayLabel: String {
        switch self {
        case .percent: return "Percentage first"
        case .letter: return "Letter first"
        }
    }
}

public extension CourseDensity {
    var displayLabel: String {
        switch self {
        case .comfortable: return "Comfortable"
        case .compact: return "Compact"
        }
    }
}

public extension ConnectionTone {
    var color: Color {
        switch self {
        case .connected: return GVColors.gradeText
        case .error: return GVColors.danger
        case .neutral: return GVColors.muted
        }
    }
}
