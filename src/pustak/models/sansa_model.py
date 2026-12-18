from __future__ import annotations

import numpy as np
from scipy import sparse

from pustak.cf import FeedbackModel
from pustak.models.base import binarize, register


@register("sansa")
class SANSA(FeedbackModel):
    name = "sansa"
    # One fit takes about 25 minutes on 8 CPUs: keep finished trials across host losses.
    RESUMABLE = True

    def fit(
        self,
        train: sparse.csr_matrix,
        *,
        l2: float = 20.0,
        weight_matrix_density: float = 5e-5,
        factorizer: str = "icf",
        min_weight: float = 3,
        neg_weight: float = 0.0,
        **_: object,
    ) -> None:
        from sansa import SANSA as LibrarySANSA
        from sansa import (
            CHOLMODGramianFactorizerConfig,
            ICFGramianFactorizerConfig,
            SANSAConfig,
            UMRUnitLowerTriangleInverterConfig,
        )

        self.set_feedback(min_weight, neg_weight)
        if factorizer == "icf":
            factor_config = ICFGramianFactorizerConfig(
                factorization_shift_step=1e-3, factorization_shift_multiplier=2.0
            )
        elif factorizer == "cholmod":
            factor_config = CHOLMODGramianFactorizerConfig()
        else:
            raise ValueError("factorizer must be icf or cholmod")

        # On tiny catalogues, UMR can hit an empty sparse reduction during fine-tuning.
        # Keep the initial inversion scan and skip refinement for these fits.
        finetune_steps = 0 if train.shape[1] <= 32 else 5
        config = SANSAConfig(
            l2=l2,
            weight_matrix_density=weight_matrix_density,
            gramian_factorizer_config=factor_config,
            lower_triangle_inverter_config=UMRUnitLowerTriangleInverterConfig(
                scans=1, finetune_steps=finetune_steps
            ),
        )
        model = LibrarySANSA(config)
        model.fit(binarize(train, min_weight))
        w1, w2 = model.weights
        self.w1 = sparse.csr_matrix(w1, dtype=np.float32)
        self.w2 = sparse.csr_matrix(w2, dtype=np.float32)

    def scores(self, foldin: sparse.csr_matrix) -> np.ndarray:
        return (self.feedback(foldin) @ self.w1 @ self.w2).toarray()
