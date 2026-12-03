// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {SpendingVault} from "../src/SpendingVault.sol";
import {TestUSD} from "../src/TestUSD.sol";

contract SpendingVaultTest is Test {
    SpendingVault vault;
    TestUSD usd;
    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address seller = makeAddr("seller");
    address attacker = makeAddr("attacker");

    uint256 constant PER_TX = 5e6; // 5 USD
    uint256 constant DAILY = 12e6; // 12 USD

    function setUp() public {
        vm.warp(1_780_000_000);
        usd = new TestUSD();
        vault = new SpendingVault(owner, address(usd), agent, PER_TX, DAILY);
        usd.mint(address(vault), 100e6);
    }

    // ── 정상 지출 ──

    function test_spendWithinLimits() public {
        vm.prank(agent);
        vault.spend(seller, 5e6);
        assertEq(usd.balanceOf(seller), 5e6);
        assertEq(vault.spentToday(), 5e6);
        assertEq(vault.remainingToday(), 7e6);
    }

    function test_dailyResetsNextDay() public {
        vm.startPrank(agent);
        vault.spend(seller, 5e6);
        vault.spend(seller, 5e6);
        vault.spend(seller, 2e6);
        vm.warp(block.timestamp + 1 days);
        vault.spend(seller, 5e6);
        vm.stopPrank();
        assertEq(vault.spentToday(), 5e6);
        assertEq(usd.balanceOf(seller), 17e6);
    }

    // ── 한도 초과 ──

    function test_revert_overPerTxLimit() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SpendingVault.OverPerTxLimit.selector, 5e6 + 1, PER_TX));
        vault.spend(seller, 5e6 + 1);
        assertEq(usd.balanceOf(seller), 0);
    }

    function test_revert_overDailyLimit() public {
        vm.startPrank(agent);
        vault.spend(seller, 5e6);
        vault.spend(seller, 5e6);
        vm.expectRevert(abi.encodeWithSelector(SpendingVault.OverDailyLimit.selector, 3e6, 10e6, DAILY));
        vault.spend(seller, 3e6);
        vm.stopPrank();
        assertEq(usd.balanceOf(seller), 10e6);
    }

    function testFuzz_neverExceedsDaily(uint256[8] memory amounts) public {
        vm.startPrank(agent);
        for (uint256 i; i < amounts.length; ++i) {
            uint256 a = bound(amounts[i], 1, PER_TX);
            try vault.spend(seller, a) {} catch {}
        }
        vm.stopPrank();
        assertLe(usd.balanceOf(seller), DAILY);
    }

    // ── 에이전트가 아닌 호출자 ──

    function test_revert_nonAgentSpend() public {
        vm.prank(attacker);
        vm.expectRevert(SpendingVault.NotAgent.selector);
        vault.spend(attacker, 1e6);
        // 주인도 spend로는 못 꺼낸다 (주인은 withdraw)
        vm.prank(owner);
        vm.expectRevert(SpendingVault.NotAgent.selector);
        vault.spend(owner, 1e6);
    }

    // ── 정지 ──

    function test_revert_spendWhilePaused() public {
        vm.prank(owner);
        vault.pause();
        assertEq(vault.remainingToday(), 0);
        vm.prank(agent);
        vm.expectRevert(SpendingVault.VaultPaused.selector);
        vault.spend(seller, 1e6);

        vm.prank(owner);
        vault.unpause();
        vm.prank(agent);
        vault.spend(seller, 1e6);
        assertEq(usd.balanceOf(seller), 1e6);
    }

    function test_revert_nonOwnerPause() public {
        vm.prank(agent);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.pause();
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.unpause();
    }

    // ── 주인 전용 설정 ──

    function test_revert_nonOwnerSetLimits() public {
        vm.prank(agent);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.setLimits(type(uint256).max, type(uint256).max);
        vm.prank(attacker);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.setLimits(type(uint256).max, type(uint256).max);
        assertEq(vault.perTxLimit(), PER_TX);
        assertEq(vault.dailyLimit(), DAILY);
    }

    function test_revert_nonOwnerAdmin() public {
        vm.startPrank(agent);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.setAgent(attacker);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.setPayee(attacker, true);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.setAllowlistEnabled(false);
        vm.expectRevert(SpendingVault.NotOwner.selector);
        vault.withdraw(attacker, 1e6);
        vm.stopPrank();
    }

    function test_ownerSetLimits() public {
        vm.prank(owner);
        vault.setLimits(1e6, 2e6);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SpendingVault.OverPerTxLimit.selector, 2e6, 1e6));
        vault.spend(seller, 2e6);
    }

    // ── 허용 목록 ──

    function test_allowlist() public {
        vm.startPrank(owner);
        vault.setPayee(seller, true);
        vault.setAllowlistEnabled(true);
        vm.stopPrank();

        vm.startPrank(agent);
        vault.spend(seller, 1e6);
        vm.expectRevert(abi.encodeWithSelector(SpendingVault.PayeeNotAllowed.selector, attacker));
        vault.spend(attacker, 1e6);
        vm.stopPrank();
        assertEq(usd.balanceOf(attacker), 0);
    }

    // ── 에이전트 교체·회수 ──

    function test_rotateAgent() public {
        address agent2 = makeAddr("agent2");
        vm.prank(owner);
        vault.setAgent(agent2);
        vm.prank(agent);
        vm.expectRevert(SpendingVault.NotAgent.selector);
        vault.spend(seller, 1e6);
        vm.prank(agent2);
        vault.spend(seller, 1e6);
    }

    function test_ownerWithdrawWhilePaused() public {
        vm.startPrank(owner);
        vault.pause();
        vault.withdraw(owner, 100e6);
        vm.stopPrank();
        assertEq(usd.balanceOf(owner), 100e6);
    }

    function test_revert_constructorZero() public {
        vm.expectRevert(SpendingVault.ZeroAddress.selector);
        new SpendingVault(owner, address(usd), address(0), PER_TX, DAILY);
    }
}
