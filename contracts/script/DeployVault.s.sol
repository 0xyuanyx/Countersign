// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {SpendingVault} from "../src/SpendingVault.sol";
import {TestUSD} from "../src/TestUSD.sol";

/// @notice 한도 금고 테스트넷 시연 배포. **테스트넷 전용** — 메인넷(177)에서는 멈춘다.
///  키는 script/vault-demo.sh가 맥 키체인에서 환경변수로만 넘긴다 (OURYN_DEV_MNEMONIC).
///   - 0번 계정: 주인(owner) — 배포·한도 설정·정지
///   - 10번 계정: 금고 에이전트 — spend만 부를 수 있다
///  하는 일: TestUSD 배포 → 금고 배포(1회 5, 하루 12) → 금고에 100 발행 → 판매처 허용 목록 켜기
///          → 에이전트 가스 조금 보내기 → 에이전트가 한도 안에서 5 지출 (정상 1건)
contract DeployVault is Script {
    uint256 constant HSK_MAINNET = 177;
    uint256 constant PER_TX = 5e6;
    uint256 constant DAILY = 12e6;

    function run() external {
        require(block.chainid != HSK_MAINNET, "testnet only");
        require(vm.envOr("OURYN_DEPLOYER_KEY", uint256(0)) == 0, "mainnet key must not be set");
        string memory mn = vm.envString("OURYN_DEV_MNEMONIC");
        uint256 ownerPk = vm.deriveKey(mn, 0);
        uint256 agentPk = vm.deriveKey(mn, 10); // 1·2·5·6번은 지갑 에이전트가 쓰고 있어 겹치지 않게 10번
        address owner = vm.addr(ownerPk);
        address agent = vm.addr(agentPk);
        address seller = vm.envAddress("VAULT_SELLER");
        console.log("chain", block.chainid);
        console.log("owner", owner);
        console.log("agent", agent);
        console.log("seller", seller);

        vm.startBroadcast(ownerPk);
        TestUSD usd = new TestUSD();
        SpendingVault vault = new SpendingVault(owner, address(usd), agent, PER_TX, DAILY);
        usd.mint(address(vault), 100e6);
        vault.setPayee(seller, true);
        vault.setAllowlistEnabled(true);
        if (agent.balance < 0.005 ether) payable(agent).transfer(0.01 ether);
        vm.stopBroadcast();

        vm.startBroadcast(agentPk);
        vault.spend(seller, PER_TX);
        vm.stopBroadcast();

        console.log("TestUSD", address(usd));
        console.log("SpendingVault", address(vault));
    }
}
