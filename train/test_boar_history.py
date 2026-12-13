"""Verify the public Boarlock history block survives expansion with an older opponent."""
import ppo


def describe(decks):
    arena = ppo.Arena(2, 35, decks)
    try:
        return dict(names=arena.names, obs=arena.obs, act=arena.act, timers=False, extra=False,
                    stages=False, imbue=False, pile=False, warrior=False)
    finally:
        arena.close()


old = describe(['priest-shadow', 'priest-shadow'])
boar = describe(['priest-shadow', 'warlock-boar'])
flipped = describe(['warlock-boar', 'priest-shadow'])
assert ppo.BOAR_CARD not in old['names']
assert ppo.BOAR_CARD in boar['names']
assert ppo.state_sources(old, boar)[-6:] == [None]*6
assert ppo.state_sources(boar, flipped)[-6:] == list(range(boar['obs']-6, boar['obs']))
assert len(ppo.state_sources(boar, flipped)) == flipped['obs']
assert len(ppo.step_sources(old, boar)) == boar['act']
print('Boarlock history: migration OK')
