import SwiftUI
import SafariServices
import WebKit
import GradeCore

private func isAllowedPortalURL(_ url: URL?) -> Bool {
    guard let url else { return false }
    if url.absoluteString == "about:blank" { return true }
    return url.scheme?.lowercased() == "https"
}

private func isSecureHTTPSURL(_ url: URL?) -> Bool {
    url?.scheme?.lowercased() == "https"
}

struct PortalWebView: UIViewRepresentable {
    let url: URL
    @Binding var isLoading: Bool
    @Binding var loadError: String?
    let reloadTrigger: Int

    func makeCoordinator() -> Coordinator {
        Coordinator(
            isLoading: $isLoading,
            loadError: $loadError,
            lastReloadTrigger: reloadTrigger
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        if isSecureHTTPSURL(url) {
            webView.load(URLRequest(url: url))
        } else {
            Task { @MainActor in
                isLoading = false
                loadError = "Only secure HTTPS portal sign-in links are allowed."
            }
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {
        guard context.coordinator.lastReloadTrigger != reloadTrigger else { return }
        context.coordinator.lastReloadTrigger = reloadTrigger
        guard isSecureHTTPSURL(url) else {
            Task { @MainActor in
                isLoading = false
                loadError = "Only secure HTTPS portal sign-in links are allowed."
            }
            return
        }
        Task { @MainActor in
            loadError = nil
            isLoading = true
        }
        uiView.load(URLRequest(url: url))
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        @Binding var isLoading: Bool
        @Binding var loadError: String?
        var lastReloadTrigger: Int

        init(
            isLoading: Binding<Bool>,
            loadError: Binding<String?>,
            lastReloadTrigger: Int
        ) {
            _isLoading = isLoading
            _loadError = loadError
            self.lastReloadTrigger = lastReloadTrigger
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
        ) {
            if isAllowedPortalURL(navigationAction.request.url) {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                if navigationAction.targetFrame?.isMainFrame != false {
                    isLoading = false
                    loadError = "This sign-in step tried to open a non-HTTPS or external app link. Tap the Safari button in the top right to finish sign-in if needed."
                }
            }
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if navigationAction.targetFrame == nil,
               let targetURL = navigationAction.request.url,
               isSecureHTTPSURL(targetURL) {
                webView.load(navigationAction.request)
            }
            return nil
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            isLoading = true
            loadError = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isLoading = false
            loadError = nil
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleNavigationError(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleNavigationError(error)
        }

        private func handleNavigationError(_ error: Error) {
            let nsError = error as NSError
            if (nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled)
                || (nsError.domain == "WebKitErrorDomain" && nsError.code == 102) {
                return
            }
            isLoading = false
            loadError = "Couldn’t load the sign-in page (\(error.localizedDescription)). Check your connection and try again."
        }
    }
}

struct SafariLinkSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let controller = SFSafariViewController(url: url)
        controller.preferredControlTintColor = UIColor(GVColors.accentBlue)
        controller.dismissButtonStyle = .done
        return controller
    }

    func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}

struct PortalSignInSheet: View {
    let title: String
    let url: URL
    let statusMessage: String?
    var feedbackMessage: String? = nil
    var feedbackTone: GVNoticeBanner.Tone = .error
    let onCancel: () -> Void
    let onFinishCheck: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var isLoading = true
    @State private var loadError: String?
    @State private var reloadTrigger = 0

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let statusMessage, !statusMessage.isEmpty {
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.small)
                        Text(statusMessage)
                            .font(.footnote)
                            .foregroundStyle(GVColors.muted)
                        Spacer()
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(GVColors.surfaceSubtle)
                    Divider()
                }

                if let feedbackMessage, !feedbackMessage.isEmpty {
                    GVNoticeBanner(tone: feedbackTone, message: feedbackMessage)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(GVColors.surface)
                    Divider()
                }

                ZStack(alignment: .top) {
                    PortalWebView(
                        url: url,
                        isLoading: $isLoading,
                        loadError: $loadError,
                        reloadTrigger: reloadTrigger
                    )
                    .id(url)
                    if isLoading {
                        ProgressView()
                            .progressViewStyle(.linear)
                            .tint(GVColors.accentBlue)
                    }
                    if let loadError {
                        VStack(spacing: 14) {
                            Image(systemName: "wifi.exclamationmark")
                                .font(.system(size: 32, weight: .medium))
                                .foregroundStyle(GVColors.danger)
                                .accessibilityHidden(true)

                            Text(loadError)
                                .font(.subheadline)
                                .foregroundStyle(GVColors.ink)
                                .multilineTextAlignment(.center)

                            Button {
                                reloadTrigger += 1
                            } label: {
                                Label("Retry", systemImage: "arrow.clockwise")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 6)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(GVColors.accentBlueFill)
                        }
                        .padding(24)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(GVColors.background)
                    }
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onCancel)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if isSecureHTTPSURL(url) {
                        Button {
                            guard isSecureHTTPSURL(url) else { return }
                            openURL(url)
                        } label: {
                            Image(systemName: "safari")
                        }
                        .accessibilityLabel("Open in Safari")
                    }

                    Button("Verify", action: onFinishCheck)
                        .fontWeight(.semibold)
                }
            }
        }
    }
}

struct PortalLiveSignInContainer: View {
    @Bindable var store: GradeViewerStore
    let provider: PortalProvider
    let onClose: () -> Void

    @State private var pollingPausedByErrors = false

    private var login: PortalLogin? {
        provider == .campus ? store.campusLogin : store.carmenLogin
    }

    private var providerTitle: String {
        provider == .campus ? "Campus Student" : "CarmenCanvas"
    }

    private var feedback: RequestFeedback? {
        store.portalFeedback[provider]
    }

    private var feedbackBannerTone: GVNoticeBanner.Tone {
        guard let feedback else { return .error }
        switch feedback.tone {
        case .offline: return .offline
        case .cooldown: return .warning
        case .error: return .error
        }
    }

    private var statusMessage: String? {
        if pollingPausedByErrors {
            return "Automatic checking paused after repeated errors. Tap Verify to try again."
        }
        return login?.attempt != nil
            ? "Sign in below — GradeViewer verifies automatically once complete."
            : "Sign in below, then tap Verify."
    }

    var body: some View {
        Group {
            if let login, let url = URL(string: login.url), isSecureHTTPSURL(url) {
                PortalSignInSheet(
                    title: providerTitle,
                    url: url,
                    statusMessage: statusMessage,
                    feedbackMessage: feedback?.message,
                    feedbackTone: feedbackBannerTone,
                    onCancel: {
                        onClose()
                        Task { await store.cancelPortalSignIn(provider) }
                    },
                    onFinishCheck: {
                        pollingPausedByErrors = false
                        Task {
                            if await store.checkPortalProgress(provider, retry: true) {
                                onClose()
                            }
                        }
                    }
                )
                .task(id: login.attempt) {
                    pollingPausedByErrors = false
                    guard login.attempt != nil else { return }
                    let maxConsecutiveErrors = 5
                    var consecutiveErrors = 0
                    while !Task.isCancelled {
                        let delaySeconds: Double = consecutiveErrors == 0
                            ? 2
                            : Double(min(30, 2 * (1 << min(consecutiveErrors - 1, 4))))
                        try? await Task.sleep(for: .seconds(delaySeconds))
                        guard !Task.isCancelled else { return }
                        if await store.checkPortalProgress(provider, retry: false) {
                            onClose()
                            return
                        }
                        if (provider == .campus ? store.campusLogin : store.carmenLogin) == nil {
                            onClose()
                            return
                        }
                        if store.portalFeedback[provider] != nil {
                            consecutiveErrors += 1
                            if consecutiveErrors >= maxConsecutiveErrors {
                                pollingPausedByErrors = true
                                return
                            }
                        } else {
                            consecutiveErrors = 0
                            pollingPausedByErrors = false
                        }
                    }
                }
            } else {
                NavigationStack {
                    VStack(spacing: 16) {
                        if let feedback {
                            GVNoticeBanner(tone: feedbackBannerTone, message: feedback.message)
                                .padding(.horizontal, 20)
                        } else if let login, URL(string: login.url).map({ !isSecureHTTPSURL($0) }) == true {
                            GVNoticeBanner(tone: .error, message: "Only secure HTTPS portal sign-in links are allowed.")
                                .padding(.horizontal, 20)
                        } else {
                            Text("Sign-in window ended.")
                                .font(.subheadline)
                                .foregroundStyle(GVColors.muted)
                        }

                        Button("Close", action: onClose)
                            .buttonStyle(.bordered)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(GVColors.background.ignoresSafeArea())
                    .navigationTitle(providerTitle)
                    .navigationBarTitleDisplayMode(.inline)
                }
            }
        }
    }
}
