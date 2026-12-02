// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";

/// @notice 테스트넷 레지스트리에 이미 남은 증거(registerAgent·record 호출)를 HSK 메인넷 레지스트리에 그대로 다시 쓴다.
///  record는 체인 위에서 에이전트 서명을 다시 검증하므로, 같은 호출 데이터가 메인넷에서도 통과해야만 기록된다.
///  - 입력: MIRROR_REGISTRY(메인넷 레지스트리), MIRROR_CALLS(테스트넷 거래 입력값, 쉼표로 구분, 오래된 순)
///  - 키: OURYN_DEPLOYER_KEY (script/mirror-mainnet.sh가 맥 키체인에서 이 프로세스 환경변수로만 넘김)
///  - 이미 기록된 주문·같은 정책 해시는 건너뛴다 (여러 번 돌려도 같은 결과)
///  - 연기 테스트 기록(수취인 0x…dEaD, 실제 결제 없음)은 옮기지 않는다
contract Mirror is Script {
    uint256 constant HSK_MAINNET = 177;
    address constant SMOKE_PAYEE = 0x000000000000000000000000000000000000dEaD;

    function run() external {
        require(block.chainid == HSK_MAINNET, "mainnet(177) only");
        require(bytes(vm.envOr("OURYN_DEV_MNEMONIC", string(""))).length == 0, "dev mnemonic must not be set");
        EvidenceRegistry reg = EvidenceRegistry(vm.envAddress("MIRROR_REGISTRY"));
        uint256 pk = vm.envUint("OURYN_DEPLOYER_KEY");
        require(reg.owner() == vm.addr(pk), "deployer key is not the registry owner");
        bytes[] memory calls = vm.envBytes("MIRROR_CALLS", ",");

        uint256 sent;
        uint256 skipped;
        vm.startBroadcast(pk);
        for (uint256 i = 0; i < calls.length; i++) {
            bytes memory data = calls[i];
            bytes4 sel = bytes4(data);
            bytes memory args = _args(data);
            if (sel == EvidenceRegistry.registerAgent.selector) {
                (address agent, bytes32 policyHash) = abi.decode(args, (address, bytes32));
                if (reg.policyHashOf(agent) == policyHash) {
                    skipped++;
                    continue;
                }
                reg.registerAgent(agent, policyHash);
                console.log("registerAgent", agent);
            } else if (sel == EvidenceRegistry.record.selector) {
                (bytes32 orderHash, EvidenceRegistry.Authorization memory a, bytes memory sig, bytes32 payTx) =
                    abi.decode(args, (bytes32, EvidenceRegistry.Authorization, bytes, bytes32));
                if (a.to == SMOKE_PAYEE || reg.recorded(orderHash)) {
                    skipped++;
                    continue;
                }
                reg.record(orderHash, a, sig, payTx);
                console.log("record", a.value, a.payChainId);
                console.logBytes32(orderHash);
            } else {
                revert("unknown call");
            }
            sent++;
        }
        vm.stopBroadcast();
        console.log("sent", sent, "skipped", skipped);
    }

    function _args(bytes memory data) private pure returns (bytes memory out) {
        require(data.length >= 4, "short call");
        out = new bytes(data.length - 4);
        for (uint256 i = 0; i < out.length; i++) {
            out[i] = data[i + 4];
        }
    }
}
