// Generated from packages/design-tokens/src/tokens.mjs. Do not edit by hand.
// To update: node packages/design-tokens/src/generate.mjs

import SwiftUI

/// Every shared color token, following the system appearance. Views read `Theme`, which names them by use.
enum DesignTokens {
    static let surfaceCanvas = Theme.adaptive(light: 0xF5F4F2, dark: 0x141312)
    static let surfaceSheet = Theme.adaptive(light: 0xFCFBF9, dark: 0x1A1917)
    static let surfaceRaised = Theme.adaptive(light: 0xFFFFFE, dark: 0x242321)
    static let surfaceSunken = Theme.adaptive(light: 0xEEECE8, dark: 0x272624)

    static let stateHover = Theme.adaptive(light: 0x1C1A17, dark: 0xFFFFFF, lightAlpha: 0.04, darkAlpha: 0.05)
    static let stateSelected = Theme.adaptive(light: 0x1C1A17, dark: 0xFFFFFF, lightAlpha: 0.07, darkAlpha: 0.08)

    static let textPrimary = Theme.adaptive(light: 0x1C1A17, dark: 0xF2F0EC)
    static let textSecondary = Theme.adaptive(light: 0x5C5852, dark: 0xB8B4AD)
    static let textTertiary = Theme.adaptive(light: 0x69645D, dark: 0xA09C95)
    static let textInverse = Theme.adaptive(light: 0xFCFBF9, dark: 0x1A1917)
    static let textLink = Theme.adaptive(light: 0x2F4F7F, dark: 0x7C9CCB)

    static let lineControl = Theme.adaptive(light: 0xE2DFDA, dark: 0x33312E)
    static let lineFocus = Theme.adaptive(light: 0x8B867E, dark: 0x7D7972)

    static let actionPrimary = Theme.adaptive(light: 0x1C1A17, dark: 0xF2F0EC)

    static let statusSuccess = Theme.adaptive(light: 0x2B7346, dark: 0x5FB57E)
    static let statusWarning = Theme.adaptive(light: 0xA04606, dark: 0xF5A623)
    static let statusDanger = Theme.adaptive(light: 0xB91C1C, dark: 0xEF6252)
    static let statusAttention = Theme.adaptive(light: 0xB83A0A, dark: 0xF47A3F)

    static let data1 = Theme.adaptive(light: 0x2F4F7F, dark: 0x7C9CCB)

    static let avatarWhite = Theme.adaptive(light: 0xFFFFFF, dark: 0xFFFFFF)
    static let avatarSand = Theme.adaptive(light: 0xF2E7D3, dark: 0xF2E7D3)
    static let avatarPeach = Theme.adaptive(light: 0xF8DCCB, dark: 0xF8DCCB)
    static let avatarRose = Theme.adaptive(light: 0xF6D5DE, dark: 0xF6D5DE)
    static let avatarLilac = Theme.adaptive(light: 0xE5DCF5, dark: 0xE5DCF5)
    static let avatarSky = Theme.adaptive(light: 0xD6E6F7, dark: 0xD6E6F7)
    static let avatarMint = Theme.adaptive(light: 0xD3EEDF, dark: 0xD3EEDF)
    static let avatarSage = Theme.adaptive(light: 0xE1E9D1, dark: 0xE1E9D1)
    static let avatarSlate = Theme.adaptive(light: 0xE1E4EA, dark: 0xE1E4EA)
}
