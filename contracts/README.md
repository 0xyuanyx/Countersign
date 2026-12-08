# contracts — EvidenceRegistry (Foundry)

```bash
forge install foundry-rs/forge-std --no-git   # lib/는 저장소에 넣지 않는다
forge test
```

배포 순서는 `script/Deploy.s.sol` 맨 위 주석을 본다. **메인넷(177) 배포 명령은 태민만 실행한다.**

## SpendingVault — 체인 위 한도 금고 (테스트넷 시연)

에이전트 자금을 담는 금고. 에이전트 키는 `spend`만 부를 수 있고, 체인이 1회 한도·하루 한도(UTC)·판매처 허용 목록·정지 상태를 확인한다. 한도·허용 목록·정지/재개·에이전트 교체·인출은 사용자만 한다. HSP 결제 흐름과는 연결하지 않는다.

```bash
forge test --match-contract SpendingVault
script/vault-demo.sh               # 시뮬레이션
script/vault-demo.sh --broadcast   # HSK 테스트넷(133): 배포·검증, 정상 지출 1건, 한도 초과 거부 1건
```

`TestUSD`는 시연용 가치 없는 토큰이다. 메인넷에 배포하지 않는다.

### HSK 테스트넷(133) 배포 기록 (12/3)

| | 주소·트랜잭션 |
|---|---|
| SpendingVault (검증됨) | [0x62aE…897E](https://testnet-explorer.hskchain.net/address/0x62aeE9C85Ef57Be211fd535af3ed223aeb55897E) — 사용자 0x0BcB…3ecF, 에이전트 0xcb44…81B4(개발 니모닉 10번), 1회 5 · 하루 12 tUSD, 허용 판매처 0x…dEaD |
| TestUSD (검증됨) | [0x9782…4704](https://testnet-explorer.hskchain.net/address/0x978252EFCf790347256233cF9cd2558C80d44704) |
| 한도 안 지출 5 tUSD (성공) | [0xd6bb…8a3b](https://testnet-explorer.hskchain.net/tx/0xd6bb97591432628e028c94dbc8ce67c40b55bec11d5fc62e398c0a7d0e988a3b) |
| 1회 한도 초과 지출 8 tUSD (체인이 거부) | [0x3835…5acf](https://testnet-explorer.hskchain.net/tx/0x383597d8a0a99770f9e14a0f94d918553f102d8ee3f971de211a4e2810d55acf) — `OverPerTxLimit(8000000, 5000000)` |
