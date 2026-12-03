// 넓은 화면(컴퓨터)에서만: 폰 컬럼은 그대로 두고, 빈 좌우에 한 줄 소개와 "폰으로 열기" QR을 둔다
import { esc } from "./ui.js";

export function desktopSides(): void {
  if (!matchMedia("(min-width: 1000px)").matches || document.querySelector(".desk-side")) return;
  const url = location.origin + "/";
  const left = document.createElement("aside");
  left.className = "desk-side desk-left";
  left.innerHTML = `
    <img src="/mark.svg" width="40" height="40" alt="">
    <h2>Countersign</h2>
    <p class="lead">AI 에이전트가 대신 결제할 때, 내가 정한 한도와 판매자 안에서만 지갑이 서명해요.</p>
    <ul>
      <li>에이전트는 청구서를 받아 오고, 지갑이 받는 주소·금액·체인·토큰·만료·서명자 여섯 칸을 대조해요</li>
      <li>처음 보는 판매자나 한도를 넘는 결제는 폰에 묻거나 막아요</li>
      <li>결제는 HSP로, 테스트넷 USDC(Ethereum Sepolia)를 써요</li>
    </ul>
    <p style="margin-top:14px"><a href="/#/runs" data-runs style="color:var(--ok);font-weight:600;text-decoration:none">실제 실행 기록 보기 ›</a><br><span class="note">HSP 결제 1건 · Sepolia tx · HSK 증빙, 주소 바꿔치기 거절 1건</span></p>
    <p class="note">폰 화면으로 만든 앱이에요 · 가운데 화면이 폰에서 보이는 그대로예요</p>`;
  const right = document.createElement("aside");
  right.className = "desk-side desk-right";
  right.innerHTML = `
    <div class="qr" aria-hidden="true"></div>
    <h3>폰으로 열기</h3>
    <p>카메라로 찍으면 이 앱이 폰에서 열려요 · 홈 화면에 추가하면 알림도 받아요</p>
    <p class="url">${esc(url.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</p>`;
  document.body.append(left, right);
  // 앱이 어느 화면에 있든 기록 화면부터 다시 연다 (부팅 때만 #/runs를 읽는다)
  left.querySelector("[data-runs]")?.addEventListener("click", (e) => {
    e.preventDefault();
    location.hash = "#/runs";
    location.reload();
  });
  void import("qrcode").then(async (QR) => {
    const svg = await QR.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#0B0B0D", light: "#F7F7F9" } });
    right.querySelector(".qr")!.innerHTML = svg;
  }).catch(() => right.querySelector(".qr")?.remove());
}
