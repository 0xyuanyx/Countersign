# contracts — EvidenceRegistry (Foundry)

```bash
forge install foundry-rs/forge-std --no-git   # lib/는 저장소에 넣지 않는다
forge test
```

배포 순서는 `script/Deploy.s.sol` 맨 위 주석을 본다. **메인넷(177) 배포 명령은 태민만 실행한다.**

## SpendingVault — 체인 위 한도 금고 (테스트넷 시연)

에이전트 자금을 담는 금고. 에이전트 키는 `spend`만 부를 수 있고, 체인이 1회 한도·하루 한도(UTC)·판매처 허용 목록·정지 상태를 확인한다. 한도·허용 목록·정지/재개·에이전트 교체·인출은 주인만 한다. HSP 결제 흐름과는 연결하지 않는다.

```bash
forge test --match-contract SpendingVault
script/vault-demo.sh               # 시뮬레이션
script/vault-demo.sh --broadcast   # HSK 테스트넷(133): 배포·검증, 정상 지출 1건, 한도 초과 거부 1건
```

`TestUSD`는 시연용 가치 없는 토큰이다. 메인넷에 배포하지 않는다.
