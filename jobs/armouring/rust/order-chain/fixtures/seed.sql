-- What the fixture runs need in the database beforehand (arm_chain, both schemas otherwise empty).
truncate sales_contract_lines, mc_boms, mc_bom_changes, bom_lines, non_chain_bom_lines, bom_chain_map, kgp_order_lines, stage_costs, sfg_input_changes, rm_layers, rm_out, coil_bobbins, steel_coils, bobbin_log, bobbin_status, bobbins_owned, bobbin_count_check, lots, sale_bill_lines, settings, sales_sync_runs, sales_mc_lines, sales_prod_orders, sales_offers, sales_offer_requests, sales_inspections, factory_items, dhulagori.factory_items restart identity cascade;
insert into sales_contract_lines (contract_no, slno, item_code, qty_ordered, qty_offered, qty_inspected, qty_di, qty_billed, pulled_at) values
  ('C1', 1, 'FG1', 1, 0, 0, 0, 0, now()), ('C1', 2, 'FG2', 1, 0, 0, 0, 0, now()), ('C2', 1, 'FG3', 1, 0, 0, 0, 0, now());
insert into mc_boms (contract_no, item_code, bom_id, drum_code, drum_name, packing_m, pulled_at) values
  ('C1', 'FG1', 'NB0', 'D0', 'old', 1000, now()), ('C1', 'FG2', 'NB2', null, null, null, now()),
  ('C2', 'FG3', 'NB3', 'D3', 'gone', 12.5, now()), ('C2', 'FG4', 'NB4', 'D4', null, 12, now()), ('C2', 'FG8', 'NB8', null, null, 1, now());
insert into bom_lines (sfg_bom, line_no, material_code, material, kg_per_km) values
  ('CB1', 2, 'RM002', 'GI wire 2.5', 1.25), ('CB1', 1, 'RM001', ' Zinc ingot ', 2.5), ('CB1', 3, 'RM003', 'Tape', 0.333),
  ('CB2', 1, 'RM001', 'Zinc ingot', 0.7), ('CB9', 1, 'RM005', 'Unused', 1);
insert into non_chain_bom_lines (bom_id, line_no, material_code, material, qty, um) values ('NB0', 1, 'RM004', 'Tape', 1, 'MTR'), ('NB0', 2, 'RM001', 'Zinc', 1, 'KG');
insert into kgp_order_lines (prod_order, stage, sfg_code, sfg_item, net_qty, done_qty, balance, sfg_bom) values
  ('P726Y-00300', 'Armouring', 'SFG1', 'Armoured', 10, 5, 5, 'CB1'),
  ('P726Y-00300', 'Laying', 'SFG2', 'Laid', 0.5, 1, 0, 'CB2'),
  ('P726Y-00301', 'Laying', 'SFG3', 'Laid', 3, 2, 1, null),
  ('P726Y-00302', 'Laying', 'SFG4', 'Not started', 3, 0, 3, 'CB1'),
  ('P726Y-00303', 'Laying', 'SFG5', 'Fixed before', 3, 3, 0, 'CB1'),
  ('P726Y-00304', 'Sheath', 'SFG6', 'No BOM lines', 4, 1, 3, 'CB3'),
  ('P726Y-00305', 'Sheath', 'SFG7', 'No start day', 4, 1, 3, 'CB1');
insert into stage_costs (prod_order, sfg_code, stage, sfg_bom, started_on, started_from, per_unit, materials) values ('P726Y-00303', 'SFG5', 'Laying', 'CB1', '2026-11-01', 'commitment', 1.5, '[]');
insert into sfg_input_changes (line_id, updated_at, old_pd, new_pd, seen_at, snapshot_id) values
  ('P726Y-00300||MC1||CB1||SFG1', '2026-11-20 09:00', '0', '5', '2026-11-21 03:00:00+00', 1),
  ('P726Y-00300||MC1||CB1||SFG1', '2026-11-10', null, '1,5', '2026-11-22 03:00:00+00', 2),
  ('P726Y-00300||MC1||CB1||SFG1', '2026-11-01', '2', '5', '2026-11-23 03:00:00+00', 3),
  ('P726Y-00300||MC1||CB1||SFG1', '2026-10-01', '0', '0', '2026-11-24 03:00:00+00', 4),
  ('P726Y-00304||MC||CB3||SFG6', null, '', '1', '2026-12-05 20:00:00+00', 5),
  ('P726Y-00304||MC||CB3||SFG6', '05-12-2026', '', '1', '2026-12-04 23:30:00+05:30', 6),
  ('P726Y-00300X||MC1||CB1||SFG1', '2026-01-01', '0', '5', '2026-01-02 03:00:00+00', 7),
  ('P726Y-00303||MC1||CB1||SFG5', '2026-01-01', '0', '5', '2026-01-02 03:00:00+00', 8);
insert into rm_layers (item_code, day, seq, qty, value) values
  ('RM001', '2026-04-01', 0, 100, 1000.55), ('RM001', '2026-11-05', 1, 50, 617.3), ('RM001', '2026-11-15', 2, 40, 500),
  ('RM002', '2026-12-10', 0, 10, 100), ('RM003', '2026-04-01', 0, 0, 5), ('RM003', '2026-05-01', 1, 3, 10.01);
insert into rm_out (item_code, day, qty) values ('RM001', '2026-10-01', 90), ('RM001', '2026-11-09', 15.5), ('RM001', '2026-11-10', 500), ('RM003', '2026-04-15', 1);
insert into steel_coils (coil_no, saved_by) values ('COIL1', 'seed');
insert into coil_bobbins (coil_id, bobbin_no, lot_no) values (1, 'b12', null), (1, 'B13', null), (1, 'B14', 'L9'), (1, 'B77', null);
insert into bobbin_log (date, shift, bobbin_no, off_time, lot_no) values
  ('2026-12-01', 'A', 'B12', '10:00', 'L1'), ('2026-12-02', 'A', 'B12', '09:00', 'L2'), ('2026-12-02', 'A', 'b12', '11:00', null),
  ('2026-12-02', 'B', 'B13', '09:00', null), ('2026-11-01', 'A', 'B77', '09:00', 'OLD');
