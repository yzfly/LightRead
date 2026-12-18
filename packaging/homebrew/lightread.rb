cask "lightread" do
  arch arm: "aarch64", intel: "x64"

  version "2.15.0"
  sha256 arm:   "6049b6b50440b6a8b319c8b793efd8a546d55d09eae9d083ceb110ba2363234b",
         intel: "fe3a5fdf3b561a3d63876f9e4382e8dca088c3911478359e958bc70d81e96009"

  url "https://github.com/yzfly/LightRead/releases/download/v#{version}/LightRead_#{version}_#{arch}.dmg",
      verified: "github.com/yzfly/LightRead/"
  name "LightRead"
  name "轻阅"
  desc "Local-first ebook and paper reader"
  homepage "https://code.jiangshu.ai/LightRead/"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: ">= :catalina"

  app "LightRead.app"

  zap trash: [
    "~/Library/Application Support/com.yzfly.lightread",
    "~/Library/Caches/com.yzfly.lightread",
    "~/Library/Logs/com.yzfly.lightread",
    "~/Library/Preferences/com.yzfly.lightread.plist",
    "~/Library/Saved Application State/com.yzfly.lightread.savedState",
    "~/Library/WebKit/com.yzfly.lightread",
  ]
end
