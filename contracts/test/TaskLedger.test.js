const { expect } = require('chai');
const { ethers } = require('hardhat');

describe('TaskLedger (bản khung)', () => {
  async function deploy() {
    const [registrar, leader, staff, stranger] = await ethers.getSigners();
    const ledger = await (await ethers.getContractFactory('TaskLedger')).deploy();
    return { ledger, registrar, leader, staff, stranger };
  }

  it('registrar là tài khoản deploy, nextTaskId bắt đầu từ 1', async () => {
    const { ledger, registrar } = await deploy();
    expect(await ledger.registrar()).to.equal(registrar.address);
    expect(await ledger.nextTaskId()).to.equal(1n);
  });

  it('registrar đăng ký được ví và phát MemberSet', async () => {
    const { ledger, leader } = await deploy();
    await expect(ledger.setMember(leader.address, 1, 3))
      .to.emit(ledger, 'MemberSet')
      .withArgs(leader.address, 1, 3);
    expect(await ledger.roleOf(leader.address)).to.equal(1n);
  });

  it('người khác gọi setMember bị revert NotRegistrar', async () => {
    const { ledger, stranger, staff } = await deploy();
    await expect(ledger.connect(stranger).setMember(staff.address, 2, 1)).to.be.revertedWithCustomError(
      ledger,
      'NotRegistrar',
    );
  });

  it('cấp mật ngoài 1 đến 3 bị revert BadClearance', async () => {
    const { ledger, staff } = await deploy();
    await expect(ledger.setMember(staff.address, 2, 4)).to.be.revertedWithCustomError(ledger, 'BadClearance');
  });

  // Gói M03 viết tiếp: mỗi chuyển trạng thái T1 đến T7 và mọi điều kiện revert ở mục 8.
  it.skip('T1 createTask hợp lệ phát TaskEvent(Create, formHash)');
  it.skip('T2 đến T7 ...');
});
